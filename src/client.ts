import type { Coda, CodaResponse, FetchInit } from '../sdk/coda'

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
  private blocked = new Map<string, number>()
  private closed = false
  private guest = ''
  private expired = false
  constructor(readonly coda: Coda, readonly session?: Credentials) {}

  fail(id: string, message: string, status?: number): never {
    throw this.coda.sources.error(id, message, status == null ? undefined : { status })
  }
  check() {
    if (this.closed) this.fail('cancelled', '请求已取消')
  }
  requireLogin() {
    this.check()
    if (!this.session || this.expired) this.fail('auth-required', '请先登录哔哩哔哩')
    return this.session
  }
  dispose() {
    this.closed = true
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
  private async acquire(priority: boolean, timeout: number) {
    const end = Date.now() + 8000
    for (;;) {
      this.check()
      const now = Date.now()
      if (now >= end) this.fail('rate-limited', '请求较多，请稍后重试')
      for (const [key, until] of this.active) if (until <= now) this.active.delete(key)
      if (this.active.size < (priority ? 4 : 3) && now >= this.next) {
        this.next = now + (priority ? 35 : 115)
        const key = Symbol()
        this.active.set(key, now + timeout + 250)
        return key
      }
      await new Promise(resolve => setTimeout(resolve, Math.max(this.next - now, priority ? 20 : 70)))
    }
  }

  async fetch(url: string, init: FetchInit = {}, priority = false, scope = ''): Promise<CodaResponse> {
    const host = url.split('/')[2]
    const timeout = init.timeout || 5500
    const token = await this.acquire(priority, timeout)
    try {
      this.check()
      if (this.expired && this.session) this.authError()
      if ([host, scope].some(k => k && (this.blocked.get(k) || 0) > Date.now()))
        this.fail('rate-limited', '哔哩哔哩要求稍后再试')
      let response: CodaResponse
      try {
        response = await this.coda.net.fetch(url, { timeout, userAgent: UA, redirect: 'error', ...init, cookies: false })
      } catch (e) {
        this.check()
        if (code(e) === 'cancelled' || code(e) === 'permission-denied') throw e
        this.fail('network', '连接哔哩哔哩失败')
      }
      this.check()
      if (response.status === 429 || response.status === 412) {
        const delay = response.headers.get('Retry-After') || ''
        const wait = Number(delay) * 1000 || Date.parse(delay) - Date.now() || 60000
        this.blocked.set(response.status === 429 || delay ? host : scope || host, Date.now() + Math.max(1000, wait))
        this.fail('rate-limited', '请求过于频繁，请稍后再试', response.status)
      }
      return response
    } finally { this.active.delete(token) }
  }

  async identifyGuest() {
    if (this.session || this.guest) return
    try {
      const fp = await this.get('frontend/finger/spi', {}, { ttl: 3600000 })
      this.guest = [3, 4].flatMap(i => safeCookie(fp['b_' + i]) ? ['buvid' + i + '=' + fp['b_' + i]] : []).join('; ')
    } catch (e) { if (code(e) !== 'network') throw e }
  }
  private async sign(params: Params) {
    const { wbi_img: w } = await this.nav()
    const hex = (s: string) => /\/([0-9a-f]{32})\./i.exec(s)?.[1] || ''
    const raw = hex(w?.img_url) + hex(w?.sub_url)
    if (raw.length !== 64) this.fail('network', '未取得有效的 WBI 密钥')
    const key = mix.map(i => raw[i]).join('')
    const encoded = query({ ...params, wts: Math.floor(Date.now() / 1000) }, true)
    return encoded + '&w_rid=' + this.coda.crypto.md5(encoded + key, 'hex')
  }
  nav() {
    return this.get('web-interface/nav', {}, { priority: true, ttl: 600000, group: 'nav' })
  }
  get(path: string, params: Params = {}, options: Options = {}): Promise<Row> {
    const key = path + '?' + query(params) + (options.sign ? '#wbi' : '')
    return this.memo(key, options.ttl ?? 60000, () => this.request(path, params, options), options.group)
  }
  async post(path: string, form: Record<string, string>) {
    const { bili_jct: csrf } = this.requireLogin()
    if (!csrf) this.fail('auth-required', '登录凭证不完整，请重新登录')
    return this.request(path, {}, { form: { ...form, csrf } })
  }
  private async request(path: string, params: Params, opts: Options): Promise<Row> {
    const api = !path.includes('://')
    const base = api ? API + path : path
    if (!api && base !== SUGGEST && base !== QR + 'generate' && base !== QR + 'poll')
      this.fail('permission-denied', '不支持的接口')
    const headers: Record<string, string> = { ...web, Accept: 'application/json' }
    if (api) {
      if (path !== 'frontend/finger/spi' && path !== 'web-interface/nav') await this.identifyGuest()
      if (this.session && !this.expired) {
        headers.Cookie = ['SESSDATA','bili_jct','DedeUserID','DedeUserID__ckMd5','buvid3','buvid4']
          .filter(k => safeCookie(this.session![k])).map(k => k + '=' + this.session![k]).join('; ')
      } else if (this.guest) headers.Cookie = this.guest
    }
    for (let attempt = 0; ; attempt++) {
      const encoded = opts.sign ? await this.sign(params) : query(params)
      let res: CodaResponse
      try {
        res = await this.fetch(base + (encoded ? '?' + encoded : ''), {
          headers, timeout: opts.timeout || 5500, ...(opts.form ? { method: 'POST', form: opts.form } : {})
        }, opts.priority, path)
        if (res.status >= 500) this.fail('network', '哔哩哔哩暂时不可用', res.status)
      } catch (e) {
        if (!attempt && api && !opts.form && code(e) === 'network') continue
        throw e
      }
      if (res.status === 401) this.authError()
      if ([403, 418].includes(res.status)) this.challenge(path, res.status)
      if (!res.ok) this.fail(res.status === 404 ? 'not-found' : 'network', '接口请求失败', res.status)
      let body: Row
      try { body = await res.json() } catch { this.fail('network', '接口没有返回 JSON，可能需要网页验证') }
      this.check()
      const status = body?.code
      const data = body?.data ?? body?.result
      if (data?.v_voucher || [-352, -412, -509, -401, -105].includes(status)) this.challenge(path, status)
      if (status === -101 && path === 'web-interface/nav' && !this.session && data?.wbi_img) return data
      if (status === -101 || status === -111) this.authError()
      if (status === -403 && opts.sign && !attempt && !opts.form) { this.invalidate('nav'); continue }
      if ([-404, 62002, 62004].includes(status)) this.fail('not-found', '内容不存在或已下架', status)
      if (status === -10403 || status === 6002003) this.fail('region-blocked', '当前地区或账号无法访问', status)
      if (status === -403 || status === -400 || status === 62012) this.fail('unavailable', '当前请求或账号无权访问该内容', status)
      if (status !== 0) this.fail('unavailable', '哔哩哔哩请求失败' + (Number.isInteger(status) ? '（' + status + '）' : ''), status)
      opts.receive?.(res)
      return data ?? {}
    }
  }
  private authError(): never {
    this.expired = true
    this.cache.clear()
    this.fail('auth-required', '登录已失效，请重新登录')
  }
  private challenge(scope: string, status: number): never {
    this.blocked.set(scope, Date.now() + 60000)
    this.fail('rate-limited', '哔哩哔哩要求验证，请在官网完成验证或重新登录后稍候再试', status)
  }
}
