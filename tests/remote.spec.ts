import { test, expect } from '@playwright/test'
import { createServer, type TLSSocket } from 'node:tls'
import { generateKeyPairSync } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { RemoteClient } from '../electron/remote-client'
import type { RemoteCommand, RemoteStatus } from '../shared/remote'

test('desktop remote is opt-in and only accepts valid LAN addresses', () => {
  const client = new RemoteClient(
    () => {},
    () => {},
  )
  expect(client.control({ type: 'status' }).phase).toBe('off')
  for (const host of ['example.com', '192.168.1.300', '0.0.0.0', '8.8.8.8']) {
    expect(() => client.control({ type: 'connect', host, port: 50000 })).toThrow()
  }
  expect(() => client.control({ type: 'connect', host: '192.168.1.1', port: 0 })).toThrow()
  expect(() =>
    client.control({
      type: 'approve',
      code: '00000000',
      grants: { record: true, camera: true, layout: true },
    }),
  ).toThrow()
})

test('paired desktop enforces grant, sequence, revision and exactly-once commands', async () => {
  test.skip(process.platform !== 'darwin', 'Uses the workstation LibreSSL fixture')
  const { privateKey: key } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    publicKeyEncoding: { format: 'pem', type: 'spki' },
    privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  })
  const cert = execFileSync(
    '/usr/bin/openssl',
    ['req', '-new', '-x509', '-sha256', '-days', '1', '-subj', '/CN=Vomate', '-key', '/dev/stdin'],
    { input: key },
  )
  let status: RemoteStatus = { phase: 'off' }
  const commands: RemoteCommand[] = []
  const responses: { id: string; type: string; message: string }[] = []
  const client = new RemoteClient(
    (value) => {
      status = value
    },
    (cmd) => commands.push(cmd),
  )
  let peer: TLSSocket
  const server = createServer({ key, cert }, (socket) => {
    peer = socket
    socket.setEncoding('utf8')
    let line = ''
    socket.on('data', (data) => {
      line += data
      const messages = line.split('\n')
      line = messages.pop()!
      for (const m of messages) {
        const msg = JSON.parse(m)
        if (msg.type === 'hello') socket.write('{"type":"verify"}\n')
        else if (msg.type === 'confirm') socket.write('{"type":"paired","session":"first"}\n')
        else responses.push(msg)
      }
    })
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No fixture port')
    client.control({ type: 'connect', host: '127.0.0.1', port: address.port })
    await expect.poll(() => status.phase).toBe('verify')
    client.control({
      type: 'approve',
      code: status.code!,
      grants: { record: true, camera: false, layout: false },
    })
    await expect.poll(() => status.phase).toBe('online')
    client.snapshot({
      revision: 2,
      phase: 'ready',
      layout: 'landscape',
      locked: false,
      ready: true,
      elapsed: 0,
      camera: false,
      publishedFps: null,
      updatedFps: null,
      replacementRate: null,
    })
    const send = (sequence: number, id: string, action = 'record.start', revision = 2) => {
      peer.write(
        JSON.stringify({
          v: 1,
          type: 'command',
          session: 'first',
          sequence,
          id,
          action,
          revision,
        }) + '\n',
      )
    }
    send(1, 'blocked', 'camera.start')
    send(2, 'stale', 'record.start', 1)
    send(6, 'skip')
    send(3, 'start')
    send(3, 'start')
    await expect.poll(() => commands.length).toBe(1)
    expect(commands[0].id).toBe('start')
    client.reply({ session: 'first', id: 'start', message: 'started' })
    send(3, 'start')
    await expect.poll(() => responses.filter((r) => r.message === 'started').length).toBe(2)
    expect(commands).toHaveLength(1)
    expect(responses.find((r) => r.id === 'blocked')?.message).toContain('未授权')
    expect(responses.find((r) => r.id === 'stale')?.message).toContain('变更')
    expect(responses.find((r) => r.id === 'skip')?.message).toContain('顺序')
    client.revoke()
    await expect.poll(() => status.phase).toBe('off')
  } finally {
    client.revoke()
    server.close()
  }
})
