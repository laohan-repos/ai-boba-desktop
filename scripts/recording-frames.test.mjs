import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyze, measure, serveCounter } from './recording-frames.mjs'
import { markerRow, readMarker, columns } from '../tests/fixtures/frame-marker.mjs'

test('the loopback server serves only the page and its marker module', async () => {
  const server = serveCounter(0)
  await once(server, 'listening')
  try {
    const url = 'http://127.0.0.1:' + server.address().port
    assert.match(await (await fetch(url + '/?fps=30')).text(), /requestAnimationFrame/)
    assert.equal((await fetch(url + '/frame-marker.mjs')).status, 200)
    assert.equal((await fetch(url + '/package.json')).status, 404)
  } finally {
    server.close()
  }
})

test('marker decoding rejects invalid data and trims overlapping pauses and boundaries', async () => {
  const bad = markerRow(12, 60)
  bad[10] ^= 255
  assert.equal(readMarker(bad), null)
  assert.deepEqual(readMarker(markerRow(0xabcdef, 30)), { fps: 30, id: 0xabcdef })
  const rows = Buffer.concat([10, 11, 11, 15, 17].map((n) => markerRow(n, 60)))
  const result = await measure(
    [rows.subarray(0, 7), rows.subarray(7)],
    ['--range', '9:19', '--pause', '12:15', '--pause', '14:16'],
  )
  assert.deepEqual(result.gaps, [
    [9, 10],
    [16, 17],
    [18, 19],
  ])
  assert.equal(result.expected, 6)
  assert.equal(result.excluded, 4)
  assert.equal(result.missing, 3)
  assert.equal(result.lossRate, 0.5)
  assert.equal((await measure([rows, bad])).lossRate, null)
  await assert.rejects(measure([rows, markerRow(5, 60)]), /编号倒退/)
  await assert.rejects(measure([rows], ['--pause', '10:20']), /全部样本/)
})

for (const [fps, width, height] of [
  [30, 1920, 1080],
  [60, 1440, 2560],
]) {
  test('offline decoding preserves repeats and gap counts at ' + fps + ' FPS', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'vomate-frames-'))
    try {
      const path = join(dir, 'sample.mp4')
      const input = Buffer.concat(
        [1, 2, 2, 4, 9, 10].map((id) => {
          const image = Buffer.alloc(columns * 16, 50)
          image.set(markerRow(id, fps))
          return image
        }),
      )
      execFileSync(
        'ffmpeg',
        [
          '-nostdin',
          '-v',
          'error',
          '-f',
          'rawvideo',
          '-s',
          columns + 'x16',
          '-pixel_format',
          'gray',
          '-framerate',
          String(fps),
          '-i',
          'pipe:0',
          '-vf',
          'scale=' + width + ':' + height + ':flags=neighbor',
          '-pix_fmt',
          'yuv420p',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          path,
        ],
        { input },
      )
      const result = await analyze(path, ['--pause', '5:9'])
      assert.equal(result.video.width, width)
      assert.equal(result.video.height, height)
      assert.equal(result.targetFps, fps)
      assert.equal(result.repeated, 1)
      assert.equal(result.lossRate, 1 / 6)
      assert.deepEqual(result.gaps, [[3, 4]])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}
