import type { RecordingAudioChannel, RecordingAudioSource } from '../../shared/types'

type AudioSource = Exclude<RecordingAudioSource, 'none'>
type SingleSource = Exclude<AudioSource, 'both'>

export function needsSystemAudio(source: RecordingAudioSource) {
  return source === 'system' || source === 'both'
}

export function needsInputAudio(source: RecordingAudioSource) {
  return source === 'input' || source === 'both'
}

export interface RecordingAudioCapture {
  sourceTracks: MediaStreamTrack[]
  track: MediaStreamTrack
  stop: () => void
}

const SYSTEM_AUDIO_UNAVAILABLE =
  '无法采集电脑声音。请检查播放设备和系统录音权限，或选择「不录声音」。'
const INPUT_AUDIO_UNAVAILABLE = '无法采集输入设备的声音。请检查设备连接和麦克风权限。'

export function stopTracks(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop())
}

async function requestAudio(
  source: SingleSource,
  deviceId: string,
  channel: RecordingAudioChannel,
) {
  try {
    if (source === 'system') {
      // Keep the required video track alive for the capture session; record the existing preview.
      return await navigator.mediaDevices.getDisplayMedia({
        audio: true,
        video: { frameRate: { max: 1 } },
      })
    }

    return await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        ...(channel === 'original' ? {} : { channelCount: { ideal: 2 } }),
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
      video: false,
    })
  } catch (error) {
    if (
      source === 'input' &&
      deviceId &&
      error instanceof DOMException &&
      (error.name === 'NotFoundError' || error.name === 'OverconstrainedError')
    ) {
      throw new Error('所选音频输入设备已不可用，请在「设置 → 声音」重新选择。')
    }
    throw new Error(source === 'system' ? SYSTEM_AUDIO_UNAVAILABLE : INPUT_AUDIO_UNAVAILABLE)
  }
}

function routeChannels(
  context: AudioContext,
  sourceTracks: MediaStreamTrack[],
  channel: RecordingAudioChannel,
  output: MediaStreamAudioDestinationNode,
) {
  // A single mix bus keeps the file to one audio track. Never connect to speakers.
  // Upmix mono microphones before selecting a side, and leave headroom for both inputs.
  const mix = new GainNode(context, {
    gain: 1 / sourceTracks.length,
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
  })
  for (const track of sourceTracks) {
    context.createMediaStreamSource(new MediaStream([track])).connect(mix)
  }
  if (channel === 'left' || channel === 'right') {
    const splitter = context.createChannelSplitter(2)
    mix.connect(splitter)
    splitter.connect(output, channel === 'left' ? 0 : 1)
  } else {
    mix.connect(output)
  }
}

export async function openRecordingAudio(
  source: AudioSource,
  deviceId: string,
  channel: RecordingAudioChannel,
  signal?: AbortSignal,
): Promise<RecordingAudioCapture> {
  signal?.throwIfAborted()
  const captured: MediaStream[] = []
  const sourceTracks: MediaStreamTrack[] = []
  let output: MediaStream | null = null
  let stopped = false
  const context = source !== 'both' && channel === 'original' ? null : new AudioContext()
  const stop = () => {
    if (stopped) return
    stopped = true
    signal?.removeEventListener('abort', stop)
    stopTracks(output)
    captured.forEach(stopTracks)
    if (context && context.state !== 'closed') void context.close().catch(() => undefined)
  }
  signal?.addEventListener('abort', stop, { once: true })

  try {
    // Start display capture during the click. Only ask for microphone access if it succeeds.
    const ready = context?.resume().then(
      () => true,
      () => false,
    )
    const sources: SingleSource[] = source === 'both' ? ['system', 'input'] : [source]
    for (const kind of sources) {
      const stream = await requestAudio(kind, deviceId, channel)
      // A permissions prompt can outlive the test panel or the recorder window.
      if (stopped) {
        stopTracks(stream)
        throw new Error('已取消声音采集。')
      }
      captured.push(stream)
      const track = stream.getAudioTracks().find((t) => t.readyState === 'live')
      if (!track) {
        throw new Error(kind === 'system' ? SYSTEM_AUDIO_UNAVAILABLE : INPUT_AUDIO_UNAVAILABLE)
      }
      sourceTracks.push(track)
    }
    if (!context) return { sourceTracks, track: sourceTracks[0], stop }
    if (!(await ready)) throw new Error('无法应用所选声道，请重新选择后重试。')
    signal?.throwIfAborted()
    if (sourceTracks.some((track) => track.readyState !== 'live')) {
      throw new Error('声音来源已断开，请检查设备后重试。')
    }
    const destination = new MediaStreamAudioDestinationNode(context, {
      channelCount: channel === 'stereo' || channel === 'original' ? 2 : 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    })
    output = destination.stream
    routeChannels(context, sourceTracks, channel, destination)
    return { sourceTracks, track: output.getAudioTracks()[0], stop }
  } catch (error) {
    stop()
    throw error
  }
}

export type AudioLevels = { left: number; right: number; quiet: boolean }
export function monitorAudio(track: MediaStreamTrack, onLevels: (levels: AudioLevels) => void) {
  const context = new AudioContext()
  const stream = context.createMediaStreamSource(new MediaStream([track]))
  const stereo = new GainNode(context, {
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
  })
  const splitter = context.createChannelSplitter(2)
  stream.connect(stereo).connect(splitter)
  const channels = [0, 1].map((index) => {
    const analyser = context.createAnalyser()
    analyser.fftSize = 1024
    splitter.connect(analyser, index)
    const buffer = new Float32Array(analyser.fftSize)
    return () => {
      analyser.getFloatTimeDomainData(buffer)
      let peak = 0
      for (const v of buffer) peak = Math.max(peak, Math.abs(v))
      return Math.max(0, Math.min(1, 1 + (20 * Math.log10(peak)) / 60))
    }
  })
  void context.resume().catch(() => undefined)
  let lastSignal = performance.now()
  const interval = window.setInterval(() => {
    const [left, right] = channels.map((read) => read())
    if (Math.max(left, right) > 0.1) lastSignal = performance.now()
    onLevels({ left, right, quiet: performance.now() - lastSignal > 6000 })
  }, 150)
  return () => {
    clearInterval(interval)
    stream.disconnect()
    void context.close().catch(() => undefined)
  }
}
