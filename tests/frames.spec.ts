import { test, expect } from '@playwright/test'
import { TextureQueue, Telemetry } from '../electron/frames'

test('a pending frame retains only the newest candidate, even on a now static page', () => {
  const sent: number[] = [],
    freed: number[] = []
  const q = new TextureQueue<{ release: () => void }>((_, seq) => sent.push(seq))
  const frame = (n: number) => ({ release: () => freed.push(n) })
  q.submit(frame(1))
  q.submit(frame(2))
  expect(sent).toEqual([1])
  q.ack(999)
  expect(freed).toEqual([])
  q.ack(1)
  expect(sent).toEqual([1, 2])
  q.submit(frame(3))
  q.submit(frame(4))
  expect(freed).toEqual([1, 3])
  q.ack(2)
  expect(sent).toEqual([1, 2, 3])
  q.clear()
  q.clear()
  expect(freed).toEqual([1, 3, 2, 4])
  q.submit(frame(5))
  q.ack(3)
  expect(freed).toHaveLength(4)
  q.ack(4)
  expect(freed).toHaveLength(5)
})

test('repeated publications are distinct from content changes', () => {
  const counts = new Telemetry(0)
  counts.input = 4
  counts.replaced = 1
  counts.published = 60
  counts.updated = 2
  expect(counts.snapshot(1000)).toMatchObject({
    publishedFps: 60,
    updatedFps: 2,
    replacementRate: 0.25,
  })
  counts.published += 60
  const later = counts.snapshot(2000)
  expect(later.updatedFps).toBe(1)
  expect(later.publishedFps).toBe(60)
})
