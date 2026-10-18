export function normalizeWebUrl(value: string): string {
  const input = value.trim()
  if (!input) throw new Error('请先输入网页地址。')
  const explicitProtocol = /^[a-z][a-z\d+.-]*:/i.test(input) && !/^localhost:\d/i.test(input)
  let url: URL
  try {
    url = new URL(explicitProtocol ? input : `https://${input}`)
  } catch {
    throw new Error('请输入有效的网页地址。')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('网页地址只支持 http:// 或 https://。')
  }
  if (!url.hostname || url.username || url.password) {
    throw new Error('请输入不包含账号密码的网页地址。')
  }
  return url.href
}
