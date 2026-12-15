import type { RecordingAudioChannel, RecordingAudioSource } from '../../shared/types'

type AudioSource = Exclude<RecordingAudioSource, 'none'>

export interface RecordingAudioCapture {
  sourceTrack: MediaStreamTrack
  track: MediaStreamTrack
  stop: () => void
}

const SYSTEM_AUDIO_UNAVAILABLE =
  '无法采集电脑声音。请检查播放设备和系统录音权限，或选择「不录声音」。'
const INPUT_AUDIO_UNAVAILABLE = '无法采集输入设备的声音。请检查设备连接和麦克风权限。'

export function stopTracks(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop())
}

async function requestAudio(source: AudioSource, deviceId: string, channel: RecordingAudioChannel) {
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
  sourceTrack: MediaStreamTrack,
  channel: Exclude<RecordingAudioChannel, 'original'>,
): MediaStream {
  const source = context.createMediaStreamSource(new MediaStream([sourceTrack]))
  const output = new MediaStreamAudioDestinationNode(context, {
    channelCount: channel === 'stereo' ? 2 : 1,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
  })
  if (channel === 'left' || channel === 'right') {
    // Upmix mono devices before splitting so either side can record the mono signal.
    const stereo = new GainNode(context, {
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
    })
    const splitter = context.createChannelSplitter(2)
    source.connect(stereo).connect(splitter)
    splitter.connect(output, channel === 'left' ? 0 : 1)
  } else {
    source.connect(output)
  }
  return output.stream
}

export async function openRecordingAudio(
  source: AudioSource,
  deviceId: string,
  channel: RecordingAudioChannel,
): Promise<RecordingAudioCapture> {
  let captured: MediaStream | null = null
  let output: MediaStream | null = null
  let stopped = false
  const context = channel === 'original' ? null : new AudioContext()
  const stop = () => {
    if (stopped) return
    stopped = true
    stopTracks(output)
    stopTracks(captured)
    if (context && context.state !== 'closed') void context.close().catch(() => undefined)
  }

  try {
    // Start both operations during the recording button's user gesture.
    const ready = context?.resume().then(
      () => true,
      () => false,
    )
    captured = await requestAudio(source, deviceId, channel)
    const sourceTrack = captured.getAudioTracks().find((track) => track.readyState === 'live')
    if (!sourceTrack) {
      throw new Error(source === 'system' ? SYSTEM_AUDIO_UNAVAILABLE : INPUT_AUDIO_UNAVAILABLE)
    }
    if (!context || channel === 'original') return { sourceTrack, track: sourceTrack, stop }
    if (!(await ready)) throw new Error('无法应用所选声道，请重新选择后重试。')
    output = routeChannels(context, sourceTrack, channel)
    return { sourceTrack, track: output.getAudioTracks()[0], stop }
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
