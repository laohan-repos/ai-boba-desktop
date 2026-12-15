import { spawn, execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { columns, counterLimit, readMarker } from '../tests/fixtures/frame-marker.mjs'

export function serveCounter(port = 51880) {
  const page = readFileSync(new URL('../tests/fixtures/frame-counter.html', import.meta.url))
  const module = readFileSync(new URL('../tests/fixtures/frame-marker.mjs', import.meta.url))
  const server = createServer((req, res) => {
    const route = req.url.split('?')[0]
    if (req.method !== 'GET' || (route !== '/' && route !== '/frame-marker.mjs')) {
      res.writeHead(404).end()
      return
    }
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader(
      'Content-Type',
      route === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
    )
    res.end(route === '/' ? page : module)
  })
  return server.listen(port, '127.0.0.1')
}

function interval(text) {
  const [a, b] = (text || '').split(':').map(Number)
  if (!/^\d+:\d+$/.test(text) || !(a < b) || b > counterLimit)
    throw new Error('请按 起始编号:结束编号 指定区间，结束编号不计入区间。')
  return [a, b]
}

// A bit per frame keeps memory bounded for long runs. Only report the first 50 gaps.
export async function measure(stream, args = []) {
  let window
  const pauses = []
  for (let i = 0; i < args.length; i += 2) {
    if (args[i] === '--pause') pauses.push(interval(args[i + 1]))
    else if (args[i] === '--range' && !window) window = interval(args[i + 1])
    else throw new Error('只能使用一个 --range 和任意多个 --pause。')
  }
  const seen = Buffer.alloc(counterLimit / 8)
  let first = Infinity,
    last = -1,
    fps,
    decoded = 0,
    unreadable = 0,
    repeated = 0,
    previous = -1
  let carry = Buffer.alloc(0)
  for await (const chunk of stream) {
    const data = carry.length ? Buffer.concat([carry, chunk]) : chunk
    let offset = 0
    for (; offset + columns <= data.length; offset += columns) {
      decoded++
      const marker = readMarker(data.subarray(offset, offset + columns))
      if (!marker) {
        unreadable++
        continue
      }
      const { id } = marker
      fps ??= marker.fps
      if (fps !== marker.fps || id < previous)
        throw new Error('编号倒退或帧率变更，请勿在录制中重载测试页或拼接样片。')
      previous = id
      if (window && (id < window[0] || id >= window[1])) continue
      first = Math.min(first, id)
      last = Math.max(last, id)
      const bit = 1 << (id % 8)
      if (seen[id >> 3] & bit && !pauses.some(([a, b]) => id >= a && id < b)) repeated++
      seen[id >> 3] |= bit
    }
    carry = data.subarray(offset)
  }
  if (carry.length || last < 0) throw new Error('没有完整的编号帧，请检查录制内容、区间及裁剪。')
  if (!window && first === last)
    throw new Error('样片只有一个有效编号，请指定预期编号范围或检查画面是否卡住。')
  const [start, end] = window ?? [first, last + 1]
  const gaps = []
  let excluded = 0,
    missing = 0,
    gapCount = 0,
    inGap = false
  for (let i = start; i < end; i++) {
    if (pauses.some(([a, b]) => i >= a && i < b)) {
      excluded++
      inGap = false
      continue
    }
    if (seen[i >> 3] & (1 << (i % 8))) {
      inGap = false
      continue
    }
    missing++
    if (!inGap) {
      gapCount++
      if (gapCount <= 50) gaps.push([i, i + 1])
      inGap = true
    } else if (gapCount <= 50) gaps[gaps.length - 1][1] = i + 1
  }
  const expected = end - start - excluded
  if (!expected) throw new Error('暂停区间覆盖了全部样本。')
  return {
    targetFps: fps,
    decoded,
    unreadable,
    repeated,
    range: [start, end],
    excluded,
    expected,
    unique: expected - missing,
    missing,
    lossRate: unreadable ? null : missing / expected,
    lossPercent: unreadable ? null : Number(((100 * missing) / expected).toFixed(4)),
    gapCount,
    gaps,
  }
}

export async function analyze(file, args = []) {
  const path = resolve(file)
  if (!statSync(path).isFile()) throw new Error('请指定本地录制文件。')
  const info = JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file,pipe',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,width,height,avg_frame_rate:format=duration',
        '-of',
        'json',
        path,
      ],
      { encoding: 'utf8' },
    ),
  )
  if (!info.streams?.length) throw new Error('录像中没有视频轨。')
  // Keep source frame timing, including repeats. Only 40 bytes per frame cross the pipe.
  const decoder = spawn(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      '-protocol_whitelist',
      'file,pipe',
      '-i',
      path,
      '-map',
      '0:v:0',
      '-vf',
      'crop=iw:trunc(ih/16):0:0,scale=' +
        columns +
        ':1:flags=area,format=gray,settb=1/1000,setpts=N',
      '-enc_time_base',
      '1:1000',
      '-fps_mode',
      'passthrough',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const done = new Promise((resolve, reject) => {
    decoder.on('error', reject)
    decoder.on('close', (code) => (code === 0 ? resolve() : reject(new Error('ffmpeg 解码失败。'))))
  })
  try {
    const [result] = await Promise.all([measure(decoder.stdout, args), done])
    return {
      video: info.streams[0],
      durationSeconds: Number(info.format?.duration) || null,
      ...result,
    }
  } finally {
    if (decoder.exitCode === null) decoder.kill()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , file, ...args] = process.argv
  try {
    if (file === 'serve') {
      const server = serveCounter(args.length ? Number(args[0]) : undefined)
      server.on('error', (error) => {
        console.error('无法启动本机测试页。', error.message)
        process.exitCode = 1
      })
      server.on('listening', () => {
        for (const fps of [30, 60])
          console.log('http://127.0.0.1:' + server.address().port + '/?fps=' + fps)
      })
    } else if (file) {
      const result = await analyze(file, args)
      console.log(JSON.stringify(result, null, 2))
      if (result.unreadable) {
        console.error('部分编号无法校验，不能据此判定丢帧率。')
        process.exitCode = 2
      }
    } else
      throw new Error(
        '用法　node scripts/recording-frames.mjs serve [端口] 或 录像路径 [--range 0:600] [--pause 100:200]',
      )
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
