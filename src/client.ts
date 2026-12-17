import type { Coda, CodaResponse, FetchInit } from '../sdk/coda'
import { Access, stageOf, type FavoriteStage, type Stage } from './access'
import { SearchVerification } from './verification'

export const SITE = 'https://www.bilibili.com/'
export const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36'
export const API = 'https://api.bilibili.com/x/'
export const PASSPORT = 'https://passport.bilibili.com/x/passport-login/'
export const QR = PASSPORT + 'web/qrcode/'
export const SUGGEST = 'https://s.search.bilibili.com/main/suggest'
export const web = { Referer: SITE, Origin: SITE.slice(0, -1) }
export type Row = Record<string, any>
export type Params = Record<string, string | number | boolean>
export type Credentials = Record<string, string>
export const list = (v: unknown): Row[] => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []
export const numberId = (v: unknown) => /^[1-9]\d{0,17}$/.test(String(v)) ? String(v) : ''
export const code = (e: unknown) => (e as { code?: string })?.code

// Only the first 32 shuffled characters enter the WBI digest.
const mix = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13]
export function query(values: Params, signing = false) {
  return Object.keys(values).sort().map(k => {
    const value = String(values[k])
    return encodeURIComponent(k) + '=' + encodeURIComponent(signing ? value.replace(/[!'()*]/g, '') : value)
  }).join('&')
}

interface Options {
  sign?: boolean
  search?: string
  favorite?: FavoriteStage
  stage?: 'account'
  ttl?: number
  priority?: boolean
  form?: Record<string, string>
  timeout?: number
  receive?: (response: CodaResponse) => void
  group?: string
}
type Entry = { until: number; result: Promise<any>; group: string }

export function safeCookie(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{1,2048}$/.test(value) && !/[;,\\"]/.test(value)
}

// One client per login. No account or signed URL is put in general plugin storage.
export class Client {
  private cache = new Map<string, Entry>()
  private active = new Map<symbol, number>()
  private next = 0
  readonly verification = new SearchVerification(this)
  private nextSearch = 0
  private closed = false
  private guest: Credentials = {}
  constructor(readonly coda: Coda, readonly session?: Credentials, private access = new Access(coda, !!session)) {}

  fail(id: string, message: string, status?: number): never {
    throw this.coda.sources.error(id, message, status == null ? undefined : { status })
  }
  check() {
    if (this.closed) this.fail('cancelled', '请求已取消')
  }
  requireLogin() {
    this.check()
    if (!this.session) this.fail('auth-required', '请先登录哔哩哔哩')
    return this.session
  }
  dispose() {
    this.closed = true
    this.verification.close()
    this.active.clear()
    this.cache.clear()
  }
  invalidate(group: string) {
    for (const [k, v] of this.cache) if (v.group === group) this.cache.delete(k)
  }
  memo<T>(key: string, ttl: number, run: () => Promise<T>, group = ''): Promise<T> {
    this.check()
    const old = this.cache.get(key)
    if (old && old.until > Date.now()) return old.result
    const result = Promise.resolve().then(() => { this.check(); return run() })
    // The host may discard a cancelled invocation without resolving its Promise.
    const entry = { result, until: Date.now() + 12000, group }
    this.cache.set(key, entry)
    if (this.cache.size > 80) {
      for (const [k, v] of this.cache) if (v.until <= Date.now()) this.cache.delete(k)
      while (this.cache.size > 72) this.cache.delete(this.cache.keys().next().value!)
    }
    const settle = (keep: boolean) => {
      if (this.cache.get(key) !== entry) return
      if (!keep || ttl <= 0) this.cache.delete(key)
      else entry.until = Date.now() + ttl
    }
    result.then(() => settle(true), () => settle(false))
    return result
  }

  // Keep each timer with the invocation that owns it. QuickJS drops that
  // invocation's timers on cancellation. A global queue would stall every
  // subsequent song. Leave one slot for the player during bulk catalog reads.
  private async acquire(priority: boolean, timeout: number, stage: Stage) {
    const end = Date.now() + 8000
    for (;;) {
      this.check()
      const now = Date.now()
      this.access.guard(stage)
      if (now >= end) this.access.transport(stage, 'rate-limited')
      for (const [key, until] of this.active) if (until <= now) this.active.delete(key)
      const pace = stage === 'search'
      if (pace) this.verification.guard()
      const next = pace ? Math.max(this.next, this.nextSearch) : this.next
      if (this.active.size < (priority ? 4 : 3) && now >= next) {
        if (pace) this.nextSearch = now + 750
        this.next = now + (priority ? 35 : 115)
        const key = Symbol()
        this.active.set(key, now + timeout + 250)
        return key
      }
      await new Promise(resolve => setTimeout(resolve, Math.max(next - now, priority ? 20 : 70)))
    }
  }

  async fetch(url: string, init: FetchInit = {}, priority = false, stage: Stage = 'media'): Promise<CodaResponse> {
    const raw = stage === 'media' || stage === 'shortLink'
    const host = raw ? url.split('/')[2] : undefined
    const timeout = init.timeout || 5500
    const token = await this.acquire(priority, timeout, stage)
    try {
      this.check()
      this.access.guard(stage, host)
      if (stage === 'search') this.verification.guard()
      let response: CodaResponse
      try {
        response = await this.coda.net.fetch(url, { timeout, userAgent: UA, redirect: 'error', ...init, cookies: false })
      } catch (e) {
        this.check()
        if (code(e) === 'cancelled') this.fail('cancelled', '请求已取消')
        return this.access.transport(stage, code(e) === 'permission-denied' ? 'permission-denied' : 'network')
      }
      this.check()
      // Media 403s belong to the CDN fallback logic, not account verification.
      if (raw && ([429, 412, 418].includes(response.status) ||
          (stage === 'shortLink' && response.status === 403) ||
          ([403, 503].includes(response.status) && response.headers.get('Retry-After'))))
        this.access.read(stage, response, undefined, undefined, host)
      return response
    } finally { this.active.delete(token) }
  }

  async read(stage: Stage, res: CodaResponse, search?: string) {
    let body: Row | undefined
    try { body = await res.json() } catch { /* HTTP denials may be HTML. */ }
    this.check()
    return this.access.read(stage, res, body, (ticket, diagnostics) => {
      if (search && safeCookie(ticket) && this.verification.supported)
        this.verification.require(search, diagnostics, ticket)
    })
  }

  async identifyGuest(favorite?: FavoriteStage) {
    if (this.session || this.guest.buvid3 || this.guest.buvid4) return
    try {
      const fp = await this.get('frontend/finger/spi', {}, { ttl: 3600000, favorite: favorite && 'device' })
      for (const i of [3, 4]) if (safeCookie(fp['b_' + i])) this.guest['buvid' + i] = fp['b_' + i]
    } catch (e) { if (code(e) !== 'network') throw e }
  }
  deviceCookies() {
    const fields = this.session || this.guest
    return ['buvid3', 'buvid4'].filter(k => safeCookie(fields[k]))
      .map(name => ({ name, value: fields[name], domain: '.bilibili.com', path: '/' }))
  }
  private async sign(params: Params, favorite?: FavoriteStage) {
    const { wbi_img: w } = await this.nav(favorite)
    const hex = (s: string) => /\/([0-9a-f]{32})\./i.exec(s)?.[1] || ''
    const raw = hex(w?.img_url) + hex(w?.sub_url)
    if (raw.length !== 64) this.fail('network', '未取得有效的 WBI 密钥')
    const key = mix.map(i => raw[i]).join('')
    const encoded = query({ ...params, wts: Math.floor(Date.now() / 1000) }, true)
    return encoded + '&w_rid=' + this.coda.crypto.md5(encoded + key, 'hex')
  }
  private nav(favorite?: FavoriteStage) {
    return this.get('web-interface/nav', {}, { priority: true, ttl: 600000, group: 'nav', favorite: favorite && 'nav' })
  }
  private cacheKey(path: string, params: Params, options: Options) {
    return (options.favorite || options.stage || stageOf(path)) + ':' + path + '?' + query(params) + (options.sign ? '#wbi' : '')
  }
  hasCached(path: string, params: Params) {
    const entry = this.cache.get(this.cacheKey(path, params, {}))
    return !!entry && entry.until > Date.now()
  }
  get(path: string, params: Params = {}, options: Options = {}): Promise<Row> {
    return this.memo(this.cacheKey(path, params, options), options.ttl ?? 60000, () => this.request(path, params, options), options.group)
  }
  async post(path: string, form: Record<string, string>, favorite?: FavoriteStage) {
    const { bili_jct: csrf } = this.requireLogin()
    if (!csrf) this.fail('auth-required', '登录凭证不完整，请重新登录')
    return this.request(path, {}, { form: { ...form, csrf }, favorite })
  }
  async gaia(action: 'register' | 'validate', fields: Credentials) {
    const csrf = this.session?.bili_jct
    const form = csrf ? { ...fields, csrf } : fields
    return this.request('gaia-vgate/v1/' + action, {}, { form })
  }
  private async request(path: string, params: Params, opts: Options): Promise<Row> {
    const api = !path.includes('://')
    const base = api ? API + path : path
    if (!api && base !== SUGGEST && base !== QR + 'generate' && base !== QR + 'poll')
      this.fail('permission-denied', '不支持的接口')
    const { favorite } = opts
    const stage = favorite || opts.stage || stageOf(path)
    this.access.guard(stage)
    if (stage === 'search') this.verification.guard()
    const headers: Record<string, string> = { ...web, Accept: 'application/json' }
    if (api) {
      if (path !== 'frontend/finger/spi' && path !== 'web-interface/nav') await this.identifyGuest(favorite)
      const fields = this.session || this.guest
      const cookies = ['SESSDATA','bili_jct','DedeUserID','DedeUserID__ckMd5','buvid3','buvid4']
        .filter(k => safeCookie(fields[k])).map(k => k + '=' + fields[k])
      if (stage === 'search' && this.verification.token) cookies.push('x-bili-gaia-vtoken=' + this.verification.token)
      if (cookies.length) headers.Cookie = cookies.join('; ')
    }
    const encoded = opts.sign ? await this.sign(params, favorite) : query(params)
    const res = await this.fetch(base + (encoded ? '?' + encoded : ''), {
      headers, timeout: opts.timeout || 5500, ...(opts.form ? { method: 'POST', form: opts.form } : {})
    }, opts.priority, stage)
    // Refresh WBI on the next user request, never replay a denied request.
    const data = await this.read(stage, res, opts.search).catch(error => {
      if (opts.sign && error?.details?.biliCode === -403) this.invalidate('nav')
      throw error
    })
    opts.receive?.(res)
    return data
  }
}
