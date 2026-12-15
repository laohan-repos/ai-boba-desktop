import { validFormat, validRequest, type Format } from '../shared/output'
import { createHmac } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { connect, type TLSSocket } from 'node:tls'
import type {
  RemoteAction,
  RemoteCommand,
  RemoteGrants,
  RemoteRequest,
  RemoteResult,
  RemoteSnapshot,
  RemoteStatus,
} from '../shared/remote'

const actions = new Map<RemoteAction, keyof RemoteGrants>([
  ['output.set', 'settings'],
  ['layout.set', 'layout'],
  ['record.start', 'record'],
  ['record.pause', 'record'],
  ['record.resume', 'record'],
  ['record.stop', 'record'],
  ['camera.start', 'camera'],
  ['camera.stop', 'camera'],
])

function pairingCode(socket: TLSSocket) {
  return String(
    socket.exportKeyingMaterial(4, 'EXPORTER-vomate-pair-v1', Buffer.alloc(0)).readUInt32BE() %
      100000000,
  ).padStart(8, '0')
}
function resumeKey(socket: TLSSocket) {
  return socket.exportKeyingMaterial(32, 'EXPORTER-vomate-resume-v1', Buffer.alloc(0))
}

type WireCommand = RemoteCommand & { type: 'command'; v: number; sequence: number }
type ServerMessage =
  | { type: 'source'; v: number; session: string; profile: Format }
  | WireCommand
  | { type: 'verify' | 'revoked' | 'ping' }
  | { type: 'paired'; session: string }

export class RemoteClient {
  private status: RemoteStatus = { phase: 'off' }
  private socket?: TLSSocket
  private resume?: { key: Buffer; certificate: string }
  private expires = 0
  private retry?: ReturnType<typeof setTimeout>
  private revision = -1
  private sequence = 0
  private running?: string
  private replies = new Map<string, RemoteResult>()

  constructor(
    private readonly onStatus: (status: RemoteStatus) => void,
    private readonly onCommand: (command: RemoteCommand) => void,
  ) {}

  private update(status: RemoteStatus) {
    this.status = status
    this.onStatus(status)
  }

  private send(payload: object) {
    if (this.socket && !this.socket.destroyed) {
      this.socket.write(JSON.stringify({ v: 1, ...payload }) + '\n')
    }
  }

  control(request: RemoteRequest) {
    if (request.type === 'connect') {
      const { host, port } = request
      if (
        !isIPv4(host) ||
        !/^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.)/.test(host) ||
        !Number.isInteger(port) ||
        port < 1024 ||
        port > 65535
      )
        throw new Error('请输入有效的局域网 IPv4 地址和配对端口')
      if (this.status.phase !== 'off') throw new Error('请先结束当前配对')
      this.update({ phase: 'connecting', host, port })
      this.open(host, port)
    } else if (request.type === 'approve') {
      if (this.status.phase !== 'verify' || this.status.code !== request.code || !this.socket) {
        throw new Error('此次配对已失效，请重新连接')
      }
      const { record, camera, layout, settings } = request.grants
      const grants = {
        record: record === true,
        camera: camera === true,
        layout: layout === true,
        settings: settings === true,
      }
      this.update({ ...this.status, phase: 'approved', grants })
      this.send({ type: 'confirm', ...grants })
    } else if (request.type === 'revoke') {
      this.revoke()
    }
    return this.status
  }

  revoke(message = '') {
    clearTimeout(this.retry)
    this.resume = undefined
    this.expires = 0
    this.running = undefined
    this.replies.clear()
    if (this.socket) {
      if (this.status.phase === 'online') {
        this.send({ type: 'revoked' })
        this.socket.end()
        this.socket.destroySoon()
      } else this.socket.destroy()
      this.socket = undefined
    }
    this.update({ phase: 'off', message })
  }

  private open(host: string, port: number) {
    // First use is quarantined until both humans compare the TLS exporter code.
    // Reconnection requires the original certificate AND proof of the previous TLS session.
    const pinned = this.resume
    const socket = connect({
      host,
      port,
      minVersion: 'TLSv1.2',
      rejectUnauthorized: !!pinned,
      ca: pinned?.certificate,
      servername: 'Vomate',
    })
    this.socket = socket
    socket.setTimeout(8000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.once('secureConnect', () => {
      if (socket !== this.socket) return socket.destroy()
      if (pinned) {
        if (socket.getPeerX509Certificate()?.toString() !== pinned.certificate)
          return socket.destroy()
        this.send({
          type: 'resume',
          proof: createHmac('sha256', pinned.key).update(resumeKey(socket)).digest('hex'),
        })
      } else this.send({ type: 'hello' })
    })
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', (chunk) => {
      if (socket !== this.socket) return
      buffer += chunk
      if (buffer.length > 16384) return socket.destroy()
      let eol
      while (socket === this.socket && !socket.destroyed && (eol = buffer.indexOf('\n')) !== -1) {
        try {
          this.receive(socket, JSON.parse(buffer.slice(0, eol)))
        } catch {
          return socket.destroy()
        }
        buffer = buffer.slice(eol + 1)
      }
    })
    socket.once('close', () => {
      if (socket !== this.socket) return
      this.socket = undefined
      this.running = undefined
      if (!this.resume) return this.revoke('配对已中断，请核对地址、端口与工作台状态')
      this.expires ||= Date.now() + 60000
      if (Date.now() >= this.expires) return this.revoke('连接已过期，请重新配对')
      this.update({ ...this.status, phase: 'offline', session: undefined, source: undefined })
      this.retry = setTimeout(() => this.open(host, port), 2000)
    })
  }

  private receive(socket: TLSSocket, msg: ServerMessage) {
    if (msg.type === 'revoked') return this.revoke('工作台已撤销配对')
    if (msg.type === 'verify' && this.status.phase === 'connecting') {
      socket.setTimeout(90000)
      this.update({ ...this.status, phase: 'verify', code: pairingCode(socket) })
      return
    }
    if (
      msg.type === 'paired' &&
      this.status.grants &&
      (this.status.phase === 'approved' || this.status.phase === 'offline')
    ) {
      // Electron's TLS binding may only expose a peer certificate once per channel.
      // On reconnect secureConnect has already compared it with the saved pin.
      const certificate = this.resume?.certificate ?? socket.getPeerX509Certificate()?.toString()
      if (
        !certificate ||
        typeof msg.session !== 'string' ||
        !msg.session ||
        msg.session.length > 64
      )
        return socket.destroy()
      this.resume ??= { key: resumeKey(socket), certificate }
      this.sequence = 0
      this.revision = -1
      this.expires = 0
      this.replies.clear()
      socket.setTimeout(10000)
      this.update({ ...this.status, phase: 'online', code: undefined, session: msg.session })
      return
    }
    if (this.status.phase !== 'online') return socket.destroy()
    if (msg.type === 'ping') return
    if (msg.type === 'source') {
      if (
        msg.v !== 1 ||
        msg.session !== this.status.session ||
        !this.status.grants?.settings ||
        !validFormat(msg.profile)
      )
        return
      const { resolution, fps } = msg.profile
      this.update({ ...this.status, source: { resolution, fps } })
      return
    }
    if (
      msg.type !== 'command' ||
      msg.v !== 1 ||
      msg.session !== this.status.session ||
      typeof msg.id !== 'string' ||
      !msg.id ||
      msg.id.length > 64
    )
      return socket.destroy()
    const { id, revision, session, action, layout } = msg
    const result = this.replies.get(id)
    if (result) return this.send({ type: 'result', ...result })
    if (this.running === id) return
    const reject = (message: string) => this.send({ type: 'result', id, session, message })
    if (msg.sequence !== this.sequence + 1) return reject('指令顺序已过期，请刷新')
    this.sequence++
    const permission = actions.get(action)
    if (!permission || !this.status.grants?.[permission]) return reject('播吧伴侣未授权此操作')
    if (action === 'layout.set' && layout !== 'landscape' && layout !== 'portrait')
      return reject('画幅无效')
    if (this.running || revision !== this.revision || revision < 0)
      return reject('播吧伴侣状态已变更，请重新确认')
    const settings = action === 'output.set' ? msg.settings : undefined
    if (action === 'output.set' && !validRequest(settings)) return reject('输出参数无效')
    this.running = id
    this.onCommand({ id, revision, session, action, layout, settings })
  }

  snapshot(state: RemoteSnapshot) {
    if (this.status.phase !== 'online') return
    this.revision = state.revision
    const {
      revision,
      phase,
      layout,
      ready,
      locked,
      elapsed,
      camera,
      publishedFps,
      updatedFps,
      replacementRate,
    } = state
    this.send({
      type: 'state',
      session: this.status.session,
      state: {
        revision,
        phase,
        layout,
        ready,
        locked,
        elapsed,
        camera,
        publishedFps,
        updatedFps,
        replacementRate,
        recordReason: state.recordReason,
        cameraReady: state.cameraReady,
        cameraReason: state.cameraReason,
        output: this.status.grants?.settings ? state.output : undefined,
      },
    })
  }

  reply({ id, session, message, output, preview, blocked }: RemoteResult) {
    if (this.status.phase !== 'online' || this.status.session !== session || this.running !== id)
      return
    const result = {
      id,
      session,
      message,
      ...(this.status.grants?.settings ? { output, preview, blocked } : {}),
    }
    this.running = undefined
    this.replies.set(id, result)
    if (this.replies.size > 64) this.replies.delete(this.replies.keys().next().value!)
    this.send({ type: 'result', ...result })
  }
}
