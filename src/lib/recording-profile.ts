import type { RecordingProfile, RecordingLayout } from '../../shared/types'
export const profiles: Record<string, RecordingProfile> = {
  标准: { resolution: 1080, fps: 30, mbps: 5 },
  高清: { resolution: 1080, fps: 60, mbps: 8 },
  超清: { resolution: 1440, fps: 60, mbps: 8 },
}
export function validProfile(p?: RecordingProfile): p is RecordingProfile {
  return (
    !!p &&
    (p.resolution === 720 || p.resolution === 1080 || p.resolution === 1440) &&
    (p.fps === 30 || p.fps === 60) &&
    Number.isInteger(p.mbps) &&
    p.mbps >= 4 &&
    p.mbps <= 24
  )
}
export function recordingSize(layout: RecordingLayout, profile: RecordingProfile) {
  const y = profile.resolution,
    x = (y * 16) / 9
  return layout === 'portrait' ? { width: y, height: x } : { width: x, height: y }
}

// A clone lets Chromium adapt only the recording, leaving the preview and camera source independent.
export async function recordingVideo(
  source: MediaStreamTrack,
  layout: RecordingLayout,
  profile: RecordingProfile,
) {
  const { width, height } = recordingSize(layout, profile)
  const track = source.clone()
  try {
    if (profile.resolution !== 1440 || profile.fps !== 60) {
      await track.applyConstraints({
        width: { exact: width },
        height: { exact: height },
        frameRate: { max: profile.fps, ideal: profile.fps },
        resizeMode: 'crop-and-scale',
      } as MediaTrackConstraints)
    }
    // Chromium resolves applyConstraints before a resized frame reaches this sink.
    // Wait for the negotiated settings without introducing a second drawing loop.
    const deadline = performance.now() + 1500
    while (track.readyState === 'live' && performance.now() < deadline) {
      const actual = track.getSettings()
      if (
        actual.width === width &&
        actual.height === height &&
        (actual.frameRate === undefined || Math.abs(actual.frameRate - profile.fps) <= 1)
      )
        return track
      await new Promise<void>((resolve) => setTimeout(resolve, 40))
    }
    throw new Error('视频尺寸未生效')
  } catch {
    track.stop()
    throw new Error(
      '当前采集设备无法输出 ' +
        width +
        ' × ' +
        height +
        ' / ' +
        profile.fps +
        ' FPS，请重新加载或切换画质。',
    )
  }
}

export async function appendBlob(
  id: string,
  blob: Blob,
  append: (id: string, data: ArrayBuffer, last: boolean) => Promise<void>,
) {
  const limit = 32 * 1024 * 1024
  for (let start = 0; start < blob.size; start += limit) {
    const end = Math.min(blob.size, start + limit)
    await append(id, await blob.slice(start, end).arrayBuffer(), end === blob.size)
  }
}
