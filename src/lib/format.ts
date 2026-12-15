export function time(seconds: number) {
  const v = Math.max(0, Math.floor(seconds))
  return [Math.floor(v / 3600), Math.floor(v / 60) % 60, v % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}
export function fileSize(bytes: number) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + ' GB'
  if (bytes < 1024 ** 2) return Math.ceil(bytes / 1024) + ' KB'
  return (bytes / 1024 ** 2).toFixed(1) + ' MB'
}
