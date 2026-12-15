import Bonjour, { type Browser, type Service } from 'bonjour-service'
import multicastDns, { type MulticastDNS } from 'multicast-dns'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import type { DiscoveredWorkbench, WorkbenchDiscoveryStatus } from '../shared/types'
import {
  WORKBENCH_APP,
  WORKBENCH_IDENTITY_PATH,
  WORKBENCH_SERVICE_TYPE,
  WORKBENCH_VERSION,
} from '../shared/workbench'

interface Candidate {
  name: string
  addresses: string[]
  port: number
  source: 'mdns' | 'known' | 'saved'
}

interface DiscoveryNetwork {
  address: string
  mdns: MulticastDNS
  browser: Browser | null
}

interface DiscoveryOptions {
  onStatus: (status: WorkbenchDiscoveryStatus) => void
  cacheFile?: string
  knownOrigins?: string[]
  serviceType?: string
  retryMs?: number
  requestTimeoutMs?: number
}

function lanAddress(address: string): boolean {
  if (isIP(address) !== 4) return false
  const [a, b] = address.split('.').map(Number)
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  )
}

function validPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65535
}

/** Advertised and known LAN endpoints must pass a fresh HTTP identity check. */
export class WorkbenchDiscovery {
  private networks: DiscoveryNetwork[] = []
  private timer: ReturnType<typeof setTimeout> | null = null
  private controller: AbortController | null = null
  private checking: Promise<void> | null = null
  private candidates = new Map<string, Candidate>()
  private lastAttempts = new Map<string, number>()
  private current: DiscoveredWorkbench | undefined
  private running = false
  private generation = 0
  private queued = false
  private networkFailed = false
  private interfaces = ''
  private cacheWrites: Promise<void> = Promise.resolve()
  private status: WorkbenchDiscoveryStatus = {
    revision: 0,
    state: 'searching',
    message: '正在发现 Mac 工作台…',
  }

  constructor(private readonly options: DiscoveryOptions) {}

  snapshot(): WorkbenchDiscoveryStatus {
    return {
      ...this.status,
      workbench: this.status.workbench ? { ...this.status.workbench } : undefined,
    }
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.generation++
    this.update('searching', '正在发现 Mac 工作台…')
    this.openNetwork()
    this.seedKnownAddresses()
    if (this.options.cacheFile) {
      const generation = this.generation
      void readFile(this.options.cacheFile, 'utf8')
        .then((text) => {
          if (!this.running || generation !== this.generation || text.length > 4096) return
          const saved = JSON.parse(text) as Partial<DiscoveredWorkbench>
          if (
            typeof saved.address === 'string' &&
            lanAddress(saved.address) &&
            typeof saved.port === 'number' &&
            validPort(saved.port)
          ) {
            this.candidates.set('saved', {
              name: typeof saved.name === 'string' ? saved.name.slice(0, 100) : 'Mac 工作台',
              addresses: [saved.address],
              port: saved.port,
              source: 'saved',
            })
            this.schedule(0)
          }
        })
        .catch(() => {
          /* A cache is optional and is never trusted without a fresh HTTP check. */
        })
    }
    this.schedule(0)
  }

  rediscover(): WorkbenchDiscoveryStatus {
    if (!this.running) this.start()
    this.generation++
    this.queued = Boolean(this.checking)
    this.controller?.abort()
    const previous = this.current
    this.current = undefined
    this.candidates.clear()
    this.seedKnownAddresses()
    if (previous)
      this.candidates.set('saved', {
        name: previous.name,
        addresses: [previous.address],
        port: previous.port,
        source: 'saved',
      })
    this.lastAttempts.clear()
    this.update('searching', '正在重新发现 Mac 工作台…')
    this.closeNetwork()
    this.openNetwork()
    this.schedule(0)
    return this.snapshot()
  }

  stop(): void {
    this.running = false
    this.generation++
    this.controller?.abort()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.queued = false
    this.closeNetwork()
  }

  private get retryMs(): number {
    return this.options.retryMs ?? 5000
  }

  private update(
    state: WorkbenchDiscoveryStatus['state'],
    message: string,
    workbench?: DiscoveredWorkbench,
  ): void {
    if (
      this.status.state === state &&
      this.status.message === message &&
      JSON.stringify(this.status.workbench) === JSON.stringify(workbench)
    )
      return
    this.status = { revision: this.status.revision + 1, state, message, workbench }
    this.options.onStatus(this.snapshot())
  }

  private closeNetwork(): void {
    const networks = this.networks
    this.networks = []
    for (const network of networks) {
      network.browser?.stop()
      network.browser?.removeAllListeners()
      network.mdns.destroy()
    }
  }

  private openNetwork(): void {
    if (!this.running || this.networks.length) return
    this.interfaces = this.interfaceSignature()
    this.networkFailed = false
    // Each socket sends on its own interface; a VMware/VPN adapter must not
    // determine the outgoing interface for the physical LAN's discovery query.
    for (const address of this.interfaceAddresses()) {
      try {
        const mdns = multicastDns({ interface: address, bind: '0.0.0.0' })
        const network: DiscoveryNetwork = { address, mdns, browser: null }
        this.networks.push(network)
        const failed = (error: Error) => {
          if (!this.running || !this.networks.includes(network)) return
          console.warn('Workbench discovery (' + address + '):', error.message)
          this.networkFailed = true
          this.schedule(this.retryMs)
        }
        mdns.on('error', failed)
        mdns.on('warning', (error) => {
          if (this.networks.includes(network))
            console.warn('Workbench discovery (' + address + '):', error.message)
        })
        this.browse(network)
      } catch (error) {
        console.warn('Workbench discovery (' + address + '):', error)
        this.networkFailed = true
      }
    }
  }

  private browse(network: DiscoveryNetwork): void {
    network.browser?.stop()
    network.browser?.removeAllListeners()
    const browser = new Bonjour.Browser(
      network.mdns,
      {
        type: this.options.serviceType ?? WORKBENCH_SERVICE_TYPE,
        protocol: 'tcp',
      },
      (service) => this.accept(service),
    )
    network.browser = browser
    browser.on('srv-update', (service) => this.accept(service))
    browser.on('txt-update', (service) => this.accept(service))
    browser.on('down', (service) => {
      this.candidates.delete(service.fqdn)
      this.schedule(0)
    })
  }

  private seedKnownAddresses(): void {
    for (const origin of (this.options.knownOrigins ?? []).slice(0, 8)) {
      try {
        const url = new URL(origin)
        const port = Number(url.port || 80)
        if (url.protocol !== 'http:' || url.username || url.password || !lanAddress(url.hostname))
          continue
        if (!validPort(port)) continue
        this.candidates.set('known:' + url.origin, {
          name: 'Mac 工作台',
          addresses: [url.hostname],
          port,
          source: 'known',
        })
      } catch {
        /* Invalid or non-LAN configured endpoints are never probed. */
      }
    }
  }

  private accept(service: Service): void {
    if (
      !this.running ||
      !validPort(service.port) ||
      String(service.txt?.app) !== WORKBENCH_APP ||
      String(service.txt?.version) !== WORKBENCH_VERSION
    )
      return
    // The announcing peer goes first; virtual network adapters may also be advertised.
    const addresses = [
      ...new Set(
        [service.referer?.address, ...(service.addresses ?? [])].filter(
          (address): address is string => typeof address === 'string' && lanAddress(address),
        ),
      ),
    ].slice(0, 8)
    if (!addresses.length || (!this.candidates.has(service.fqdn) && this.candidates.size >= 8))
      return
    const candidate: Candidate = {
      name: service.name.slice(0, 100),
      addresses,
      port: service.port,
      source: 'mdns',
    }
    const previous = this.candidates.get(service.fqdn)
    if (
      previous?.name === candidate.name &&
      previous.port === candidate.port &&
      JSON.stringify([...previous.addresses].sort()) === JSON.stringify([...addresses].sort())
    )
      return
    this.candidates.set(service.fqdn, candidate)
    if (this.checking) this.queued = true
    this.schedule(0)
  }

  private interfaceAddresses(): string[] {
    return [
      ...new Set(
        Object.values(networkInterfaces())
          .flatMap((entries) => entries ?? [])
          .filter(
            (entry) => entry.family === 'IPv4' && !entry.internal && lanAddress(entry.address),
          )
          .map((entry) => entry.address)
          .sort(),
      ),
    ]
  }

  private interfaceSignature(): string {
    return this.interfaceAddresses().join(',')
  }

  private schedule(delay: number): void {
    if (!this.running) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      if (this.checking) {
        this.queued = true
        return
      }
      const generation = this.generation
      const checking = this.check(generation)
      this.checking = checking
      void checking
        .catch((error: unknown) => {
          if (this.running && generation === this.generation) {
            console.warn('Workbench validation:', error)
            this.update('error', '工作台验证失败，稍后将重试。')
          }
        })
        .finally(() => {
          if (this.checking === checking) this.checking = null
          const next = this.queued ? 0 : this.retryMs
          this.queued = false
          this.schedule(next)
        })
    }, delay)
  }

  private async check(generation: number): Promise<void> {
    if (this.networkFailed || this.interfaces !== this.interfaceSignature()) {
      this.closeNetwork()
      this.openNetwork()
    }
    const controller = new AbortController()
    this.controller = controller
    const order = { mdns: 0, saved: 1, known: 2 }
    const candidates = [...this.candidates.values()].sort(
      (a, b) => order[a.source] - order[b.source],
    )
    if (this.current)
      candidates.unshift({
        name: this.current.name,
        addresses: [this.current.address],
        port: this.current.port,
        source: 'saved',
      })
    const tried = new Set<string>()
    const deadline = Date.now() + 8000
    candidateLoop: for (const candidate of candidates) {
      for (const address of candidate.addresses) {
        if (!this.running || generation !== this.generation) return
        if (Date.now() > deadline) break candidateLoop
        const origin = 'http://' + address + ':' + candidate.port
        if (tried.has(origin)) continue
        if (Date.now() - (this.lastAttempts.get(origin) ?? 0) < this.retryMs) continue
        tried.add(origin)
        this.lastAttempts.set(origin, Date.now())
        if (this.lastAttempts.size > 64)
          this.lastAttempts.delete(this.lastAttempts.keys().next().value!)
        if (!this.current) this.update('checking', '正在验证工作台连接…')
        const capabilities = await this.verify(origin, controller.signal)
        if (!capabilities) continue
        if (!this.running || generation !== this.generation) return
        const changed = this.current?.origin !== origin
        this.current = {
          name: candidate.name,
          address,
          port: candidate.port,
          origin,
          ...capabilities,
        }
        this.update('found', '已发现 Mac 工作台 ' + address + ':' + candidate.port, this.current)
        if (changed) this.saveCache(this.current)
        return
      }
    }
    if (!this.running || generation !== this.generation) return
    // Fresh announcements must not bypass the retry interval of a failed endpoint.
    if ((!tried.size && candidates.length) || (this.current && !tried.has(this.current.origin)))
      return
    const hadConnection = Boolean(this.current)
    this.current = undefined
    const announced = candidates.some((candidate) => candidate.source === 'mdns')
    this.update(
      'unavailable',
      hadConnection
        ? '工作台连接已断开，正在自动重试。'
        : announced
          ? '发现了工作台公告，但暂时无法验证连接，正在重试。'
          : '未连接到 Mac 工作台，正在自动重试；也可手动输入地址。',
    )
    // A new browser also refreshes address records after the Mac changes its IP.
    for (const network of this.networks) this.browse(network)
  }

  private async verify(
    origin: string,
    parent: AbortSignal,
  ): Promise<Pick<DiscoveredWorkbench, 'wsPort' | 'liveVersion'> | false> {
    const controller = new AbortController()
    const abort = () => controller.abort()
    parent.addEventListener('abort', abort, { once: true })
    if (parent.aborted) controller.abort()
    const timeout = setTimeout(abort, this.options.requestTimeoutMs ?? 1500)
    try {
      const response = await fetch(origin + WORKBENCH_IDENTITY_PATH, {
        signal: controller.signal,
        redirect: 'error',
        headers: { Accept: 'application/json', 'X-Vomate-Live': '1' },
      })
      if (!response.ok || !response.body) return false
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let size = 0
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        size += chunk.value.length
        if (size > 4096) return false
        chunks.push(chunk.value)
      }
      const identity = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        app?: unknown
        version?: unknown
        wsPort?: unknown
        liveVersion?: unknown
      }
      if (identity?.app !== WORKBENCH_APP || identity.version !== WORKBENCH_VERSION) return false
      return {
        ...(identity.liveVersion === 1 ? { liveVersion: 1 } : {}),
        ...(typeof identity.wsPort === 'number' && validPort(identity.wsPort)
          ? { wsPort: identity.wsPort }
          : {}),
      }
    } catch {
      return false
    } finally {
      clearTimeout(timeout)
      parent.removeEventListener('abort', abort)
      controller.abort()
    }
  }

  private saveCache(workbench: DiscoveredWorkbench): void {
    const file = this.options.cacheFile
    if (!file) return
    const contents = JSON.stringify(workbench)
    this.cacheWrites = this.cacheWrites
      .then(async () => {
        await writeFile(file + '.tmp', contents, 'utf8')
        await rename(file + '.tmp', file)
      })
      .catch((error: unknown) => console.warn('Workbench cache:', error))
  }
}
