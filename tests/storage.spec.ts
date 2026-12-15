import { test, expect } from '@playwright/test'
import {
  mkdir,
  symlink,
  link,
  rmdir,
  mkdtemp,
  readFile,
  writeFile,
  readdir,
  rm,
  rename,
  truncate,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RecordingStorage } from '../electron/recording-storage'

let profile: string
test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'vomate-storage-'))
})
test.afterEach(async () => {
  await rm(profile, { recursive: true, force: true })
})

const chunk = (v: string) => new TextEncoder().encode(v).buffer as ArrayBuffer

test('partial failed append preserves only committed chunks across restart and repeated exports', async () => {
  const disk = new RecordingStorage(profile, async (handle, data) => {
    if (data.toString() !== 'partial') return handle.writeFile(data)
    await handle.writeFile(data.subarray(0, 2))
    throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
  })
  const session = await disk.create('mp4', 'landscape')
  await session.append(chunk('good'))
  await session.append(chunk('incomplete'), false)
  await expect(session.append(chunk('partial'))).rejects.toThrow('ENOSPC')
  await session.finish()
  const restarted = new RecordingStorage(profile)
  const [entry] = await restarted.list()
  expect(entry).toMatchObject({ id: session.id, size: 4, incomplete: true })
  const path = join(profile, 'saved.mp4')
  await restarted.export(entry.id, path)
  expect((await readFile(path)).toString()).toBe('good')
  const retried = join(profile, 'retry.mp4')
  await restarted.export(entry.id, retried)
  expect(await readFile(retried, 'utf8')).toBe('good')
  expect(await restarted.list()).toHaveLength(1)
  await restarted.remove(entry.id)
  expect(await restarted.list()).toHaveLength(0)
  expect(await readFile(path, 'utf8')).toBe('good')
})

test('normal close and a failed save retain a retryable file, history survives restart', async () => {
  const disk = new RecordingStorage(profile)
  const session = await disk.create('webm', 'portrait')
  await session.append(chunk('left'), false)
  await session.append(chunk('right'))
  await session.finish(10)
  const [entry] = await disk.list()
  expect(entry).toMatchObject({ incomplete: false, size: 9, layout: 'portrait' })
  await expect(disk.export(session.id, join(profile, 'missing', 'clip.webm'))).rejects.toThrow()
  expect(await disk.list()).toHaveLength(1)
  const dest = join(profile, 'new.webm')
  await writeFile(dest, 'old')
  const saved = await disk.export(session.id, dest)
  expect(await readFile(dest, 'utf8')).toBe('leftright')
  expect(await disk.list()).toHaveLength(0)
  const next = new RecordingStorage(profile)
  expect(await next.history()).toEqual([saved])
  const newPath = join(profile, 'moved.webm')
  await rename(dest, newPath)
  await expect(next.savedFile(saved.id)).rejects.toThrow('重新定位')
  await next.relocate(saved.id, newPath)
  expect((await next.savedFile(saved.id)).path).toBe(newPath)
  await next.forget(saved.id)
  expect(await next.history()).toEqual([])
  expect(await readFile(newPath, 'utf8')).toBe('leftright')
})

test('corrupt size, fragment boundaries and unknown ids cannot overwrite a destination', async () => {
  const disk = new RecordingStorage(profile)
  const session = await disk.create('mp4', 'portrait')
  await session.append(chunk('first'))
  await session.append(chunk('second'), false)
  const restored = new RecordingStorage(profile)
  expect((await restored.list())[0]).toMatchObject({ size: 5, incomplete: true })
  await session.finish()
  const dest = join(profile, 'existing.mp4')
  await writeFile(dest, 'old')
  await truncate(join(profile, 'recording-recovery', session.id, 'video.mp4'), 2)
  await expect(disk.export(session.id, dest)).rejects.toThrow()
  await expect(disk.remove('../recording-recovery')).rejects.toThrow()
  expect(await readFile(dest, 'utf8')).toBe('old')
  expect((await readdir(profile)).some((file) => file.endsWith('.partial'))).toBe(false)
})

test('a temporarily unavailable checkpoint can be retried after storage is restored', async () => {
  const disk = new RecordingStorage(profile)
  const session = await disk.create('mp4', 'landscape')
  await session.append(chunk('first'))
  await session.append(chunk('last'))
  const original = join(profile, 'recording-recovery', session.id, 'manifest.json')
  const moved = join(profile, 'interruption')
  await rename(original, moved)
  await mkdir(original)
  await expect(session.finish(1)).rejects.toThrow()
  await rmdir(original)
  await rename(moved, original)
  expect((await disk.list())[0]).toMatchObject({ size: 5, incomplete: true })
  await session.finish(1)
  expect((await disk.list())[0]).toMatchObject({ size: 9, incomplete: false })
})

test('a recovery directory alias or a second link to the recording cannot replace the source', async () => {
  const disk = new RecordingStorage(profile)
  const session = await disk.create('mp4', 'landscape')
  await session.append(chunk('keep'))
  await session.finish(1)
  const folder = join(profile, 'recording-recovery', session.id)
  const source = join(folder, 'video.mp4')
  const alias = join(profile, 'alias')
  await symlink(folder, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await expect(disk.export(session.id, join(alias, 'video.mp4'))).rejects.toThrow('恢复目录外')
  await expect(disk.export(session.id, join(alias, 'other.mp4'))).rejects.toThrow('恢复目录外')
  const same = join(profile, 'duplicate.mp4')
  await link(source, same)
  await expect(disk.export(session.id, same)).rejects.toThrow('恢复目录外')
  expect(await readFile(source, 'utf8')).toBe('keep')
})
