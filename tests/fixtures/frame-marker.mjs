// One luminance row survives a portrait/landscape resize, even in 4:2:0.
export const columns = 40
export const counterLimit = 2 ** 24

function checksum(bytes) {
  let crc = 0
  for (const byte of bytes) {
    crc ^= byte
    for (let i = 0; i < 8; i++) crc = ((crc << 1) ^ (crc & 128 ? 7 : 0)) & 255
  }
  return crc
}

export function markerRow(id, fps) {
  if (!Number.isInteger(id) || id < 0 || id >= counterLimit || ![30, 60].includes(fps))
    throw new Error('编号或目标帧率无效。')
  const bytes = [fps === 30 ? 0x59 : 0xa6, id >> 16, (id >> 8) & 255, id & 255]
  bytes.push(checksum(bytes))
  return Uint8Array.from({ length: columns }, (_, i) =>
    bytes[i >> 3] & (128 >> (i % 8)) ? 255 : 0,
  )
}

export function readMarker(row) {
  if (row.length !== columns) return null
  const bytes = new Uint8Array(columns / 8)
  for (let i = 0; i < columns; i++) {
    // Reject gray or blurred markers instead of inventing an index.
    if (row[i] > 90 && row[i] < 165) return null
    if (row[i] >= 165) bytes[i >> 3] |= 128 >> (i % 8)
  }
  const fps = bytes[0] === 0x59 ? 30 : bytes[0] === 0xa6 ? 60 : 0
  if (!fps || checksum(bytes.subarray(0, 4)) !== bytes[4]) return null
  return { fps, id: bytes[1] * 65536 + bytes[2] * 256 + bytes[3] }
}
