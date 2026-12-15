import { randomUUID } from 'node:crypto'
import {
  lstat,
  realpath,
  stat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  statfs,
  writeFile,
  type FileHandle,
} from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, sep } from 'node:path'
import type { RecoverableRecording, RecordingSpace } from '../shared/storage'
import type { RecordingLayout, SavedRecording, VideoFormat } from '../shared/types'

const RESERVE = 256 * 1024 * 1024
const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/
type Manifest = RecoverableRecording & { duration: number }
type Writer = (file: FileHandle, data: Buffer) => Promise<void>

async function available(directory: string): Promise<number | null> {
  try {
    const { bavail, bsize } = await statfs(directory)
    return bavail >= 0 && bsize > 0 ? bavail * bsize : null
  } catch {
    return null
  }
}

async function writeJSON(path: string, value: unknown) {
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600, flush: true })
    await rename(temp, path)
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
}

function validMedia(entry: SavedRecording | Manifest) {
  return (
    entry &&
    UUID.test(entry.id) &&
    (entry.format === 'mp4' || entry.format === 'webm') &&
    (entry.layout === 'landscape' || entry.layout === 'portrait') &&
    Number.isSafeInteger(entry.size) &&
    entry.size >= 0 &&
    Number.isFinite(entry.duration) &&
    entry.duration >= 0
  )
}

/** The byte count is committed only after the *last* IPC slice of a MediaRecorder chunk. */
export class PendingRecording {
  private queue = Promise.resolve()
  private done?: Promise<void>
  private stopped = false
  private error?: Error
  private completeBytes = 0
  private lastSync = 0
  writtenBytes = 0
  constructor(
    private readonly manifest: Manifest,
    private readonly path: string,
    private readonly handle: FileHandle,
    private readonly write: Writer,
  ) {}

  get id() {
    return this.manifest.id
  }

  append(data: ArrayBuffer, endOfChunk = true): Promise<void> {
    if (this.stopped) throw new Error('录制已经停止。')
    if (
      !(data instanceof ArrayBuffer) ||
      !data.byteLength ||
      data.byteLength > 32 * 1024 * 1024 ||
      typeof endOfChunk !== 'boolean'
    )
      throw new Error('视频分段数据无效。')
    const written = this.queue.then(async () => {
      if (this.error) throw this.error
      await this.write(this.handle, Buffer.from(data))
      this.writtenBytes += data.byteLength
      if (endOfChunk) {
        this.completeBytes = this.writtenBytes
        if (!this.lastSync || Date.now() - this.lastSync >= 5000) await this.checkpoint()
      }
    })
    this.queue = written.catch((error) => {
      this.error = error instanceof Error ? error : new Error(String(error))
    })
    return written
  }

  private async checkpoint(duration?: number, file = this.handle) {
    await file.sync()
    const incomplete =
      duration === undefined || !!this.error || this.completeBytes !== this.writtenBytes
    const reason = this.error
      ? '写入失败，片段可能无法播放。'
      : incomplete
        ? '录制中断，片段可能无法播放。'
        : '录制完成，尚未另存。'
    await writeJSON(this.path, {
      ...this.manifest,
      size: this.completeBytes,
      incomplete,
      reason,
      duration: duration ?? 0,
    })
    this.lastSync = Date.now()
  }

  finish(duration?: number): Promise<void> {
    this.stopped = true
    // A failed final checkpoint can be retried, but the session cannot accept new data.
    return (this.done ??= this.queue
      .then(async () => {
        const file =
          this.handle.fd === -1
            ? await open(join(dirname(this.path), 'video.' + this.manifest.format), 'r+')
            : this.handle
        try {
          await this.checkpoint(duration, file)
        } finally {
          await file.close()
        }
      })
      .catch((error) => {
        this.done = undefined
        throw error
      }))
  }
}

export class RecordingStorage {
  private readonly root: string
  private readonly historyPath: string
  constructor(
    private readonly profile: string,
    private readonly write: Writer = (file, data) => file.writeFile(data),
  ) {
    this.root = join(profile, 'recording-recovery')
    this.historyPath = join(profile, 'recordings.json')
  }

  async space(writtenBytes = 0): Promise<RecordingSpace> {
    return {
      availableBytes: (await available(this.root)) ?? (await available(this.profile)),
      reserveBytes: RESERVE,
      writtenBytes,
    }
  }

  async create(format: VideoFormat, layout: RecordingLayout) {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const { availableBytes } = await this.space()
    if (availableBytes !== null && availableBytes <= RESERVE)
      throw new Error('录像恢复目录可用空间不足，请先腾出空间。')
    const id = randomUUID()
    const dir = join(this.root, id)
    await mkdir(dir, { mode: 0o700 })
    try {
      const initial: Manifest = {
        id,
        format,
        layout,
        createdAt: Date.now(),
        size: 0,
        duration: 0,
        incomplete: true,
        reason: '录制中断，片段可能无法播放。',
      }
      const path = join(dir, 'manifest.json')
      await writeJSON(path, initial)
      const handle = await open(join(dir, 'video.' + format), 'wx', 0o600)
      return new PendingRecording(initial, path, handle, this.write)
    } catch (error) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
      throw error
    }
  }

  async entry(id: string): Promise<Manifest> {
    if (typeof id !== 'string' || !UUID.test(id)) throw new Error('录制编号无效。')
    const dir = join(this.root, id)
    if (!(await lstat(dir)).isDirectory()) throw new Error('无法读取录像目录。')
    const meta: Manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
    if (
      !validMedia(meta) ||
      meta.id !== id ||
      !Number.isFinite(meta.createdAt) ||
      typeof meta.incomplete !== 'boolean' ||
      typeof meta.reason !== 'string'
    )
      throw new Error('录像清单损坏。')
    const file = await lstat(join(dir, 'video.' + meta.format))
    if (!file.isFile() || file.size < meta.size) throw new Error('录像长度与恢复清单不符。')
    return meta
  }

  async list(): Promise<RecoverableRecording[]> {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    const entries: Manifest[] = []
    for (const name of await readdir(this.root)) {
      if (!UUID.test(name)) continue
      // Keep unknown or malformed directories for manual recovery.
      try {
        entries.push(await this.entry(name))
      } catch {
        continue
      }
    }
    return entries.sort((a, b) => b.createdAt - a.createdAt)
  }

  async remove(id: string) {
    const meta = await this.entry(id)
    const dir = join(this.root, id)
    // Never recursively remove unrecognized files that may share this directory.
    await rm(join(dir, 'video.' + meta.format))
    await rm(join(dir, 'manifest.json'))
    await rmdir(dir).catch(() => undefined)
  }

  async export(id: string, destination: string): Promise<SavedRecording> {
    const { size, format, duration, layout, incomplete } = await this.entry(id)
    if (!size) throw new Error('没有可导出的完整分段。')
    if (!isAbsolute(destination) || extname(destination).toLowerCase() !== '.' + format)
      throw new Error('请选择恢复目录外的录像文件。')
    // Resolve the directory before creating the staging file. A folder alias can otherwise
    // make an apparently external export overwrite the sole copy in recording-recovery.
    const [dir, root] = await Promise.all([realpath(dirname(destination)), realpath(this.root)])
    destination = join(dir, basename(destination))
    const key = (path: string) =>
      process.platform === 'linux' ? path : path.normalize('NFC').toLowerCase()
    if (key(destination).startsWith(key(root) + sep))
      throw new Error('请选择恢复目录外的录像文件。')
    const existing = await stat(destination, { bigint: true }).catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (existing) {
      const source = await stat(join(root, id, 'video.' + format), { bigint: true })
      if (existing.dev === source.dev && existing.ino === source.ino)
        throw new Error('请选择恢复目录外的录像文件。')
    }
    const free = await available(dir)
    if (free !== null && free < size) throw new Error('保存位置可用空间不足，请选择其他位置。')
    const temp = join(dir, '.vomate-' + randomUUID() + '.partial')
    try {
      const source = await open(join(this.root, id, 'video.' + format), 'r')
      try {
        const copy = await open(temp, 'wx', 0o600)
        try {
          // A failed write can leave an uncommitted tail. Never copy past a checkpoint.
          const buffer = Buffer.allocUnsafe(Math.min(size, 1024 * 1024))
          let remaining = size
          while (remaining > 0) {
            const { bytesRead } = await source.read(buffer, 0, Math.min(remaining, buffer.length))
            if (!bytesRead) throw new Error('录像文件读取不完整。')
            await copy.writeFile(buffer.subarray(0, bytesRead))
            remaining -= bytesRead
          }
          await copy.sync()
          if ((await copy.stat()).size !== size) throw new Error('无法核对保存的视频长度。')
        } finally {
          await copy.close()
        }
      } finally {
        await source.close()
      }
      await rename(temp, destination)
    } finally {
      await rm(temp, { force: true }).catch(() => undefined)
    }
    const saved = {
      id: incomplete ? randomUUID() : id,
      name: basename(destination),
      path: destination,
      size,
      duration,
      layout,
      format,
    }
    // The destination is durable here. Failure updating preferences must not lose an export.
    await this.remember(saved).catch(console.error)
    if (!incomplete) await this.remove(id).catch(console.error)
    return saved
  }

  async history(): Promise<SavedRecording[]> {
    let rows: unknown
    try {
      rows = JSON.parse(await readFile(this.historyPath, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new Error('无法读取录像历史。', { cause: error })
    }
    if (!Array.isArray(rows)) throw new Error('无法读取录像历史。')
    return rows.filter(
      (row: SavedRecording) =>
        validMedia(row) &&
        typeof row.path === 'string' &&
        isAbsolute(row.path) &&
        basename(row.path) === row.name &&
        extname(row.path).toLowerCase() === '.' + row.format,
    )
  }

  private async remember(saved: SavedRecording) {
    const rest = (await this.history()).filter(
      (row) => row.id !== saved.id && row.path !== saved.path,
    )
    await writeJSON(this.historyPath, [saved, ...rest])
  }

  async forget(id: string) {
    await writeJSON(
      this.historyPath,
      (await this.history()).filter((row) => row.id !== id),
    )
  }

  async find(id: string) {
    const record = (await this.history()).find((row) => row.id === id)
    if (!record) throw new Error('找不到该录像记录。')
    return record
  }

  async savedFile(id: string) {
    const item = await this.find(id)
    const info = await lstat(item.path).catch(() => null)
    if (!info?.isFile()) throw new Error('录像文件已移动或丢失，请重新定位。')
    return item
  }

  async relocate(id: string, path: string) {
    const record = await this.find(id)
    if (!isAbsolute(path) || extname(path).toLowerCase() !== '.' + record.format)
      throw new Error('请选择同格式的录像文件。')
    const info = await lstat(path)
    if (!info.isFile() || info.size !== record.size) throw new Error('文件与原录像大小不符。')
    const saved = { ...record, path, name: basename(path) }
    await this.remember(saved)
    return saved
  }
}
