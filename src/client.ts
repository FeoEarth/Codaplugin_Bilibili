import type { Coda, CodaResponse, FetchInit } from '../sdk/coda'
import { FavoriteAccess, type FavoriteStage } from './favoriteAccess'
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
  ttl?: number
  priority?: boolean
  form?: Record<string, string>
  timeout?: number
  receive?: (response: CodaResponse) => void
  group?: string
}
type Cooldown = { until: number; status: number; verification: boolean }
type Entry = { until: number; result: Promise<any>; group: string }

function voucher(body?: Row) {
  const value = body?.data?.v_voucher || body?.result?.v_voucher || body?.v_voucher
  return safeCookie(value) ? value : ''
}
function needsVerification(body?: Row) {
  return !!voucher(body) || [-352, -401, -105].includes(body?.code)
}

export function safeCookie(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{1,2048}$/.test(value) && !/[;,\\"]/.test(value)
}

// One client per login. No account or signed URL is put in general plugin storage.
export class Client {
  private cache = new Map<string, Entry>()
  private active = new Map<symbol, number>()
  private next = 0
  private readonly favorites: FavoriteAccess
  readonly verification = new SearchVerification(this)
  private nextSearch = 0
  private blocked = new Map<string, Cooldown>()
  private closed = false
  private guest: Credentials = {}
  private expired = false
  constructor(readonly coda: Coda, readonly session?: Credentials) { this.favorites = new FavoriteAccess(coda) }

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
  private async acquire(priority: boolean, timeout: number, scope: string, pace: boolean, favorite?: FavoriteStage) {
    const end = Date.now() + 8000
    for (;;) {
      this.check()
      const now = Date.now()
      if (favorite) this.favorites.guard()
      if (now >= end) {
        if (favorite) this.favorites.limited(favorite)
        this.fail('rate-limited', '请求较多，请稍后重试')
      }
      for (const [key, until] of this.active) if (until <= now) this.active.delete(key)
      if (scope === 'search') this.verification.guard()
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

  async fetch(url: string, init: FetchInit = {}, priority = false, scope = '', favorite?: FavoriteStage): Promise<CodaResponse> {
    const host = url.split('/')[2]
    const timeout = init.timeout || 5500
    const token = await this.acquire(priority, timeout, scope, scope === 'search' && url.includes('/search/type?'), favorite)
    try {
      this.check()
      if (favorite) this.favorites.guard()
      if (this.expired && this.session) {
        if (favorite) this.favorites.transport(favorite, 'auth-required')
        this.authError()
      }
      for (const key of favorite ? [host] : [host, scope]) {
        const block = key && this.blocked.get(key)
        if (block && block.until > Date.now()) {
          if (favorite) this.favorites.limited(favorite, block.until, block.status)
          this.explain(block)
        }
      }
      let response: CodaResponse
      try {
        response = await this.coda.net.fetch(url, { timeout, userAgent: UA, redirect: 'error', ...init, cookies: false })
      } catch (e) {
        this.check()
        if (favorite && code(e) === 'permission-denied') this.favorites.transport(favorite, 'permission-denied')
        if (favorite && code(e) === 'cancelled') this.fail('cancelled', '请求已取消')
        if (code(e) === 'cancelled' || code(e) === 'permission-denied') throw e
        this.fail('network', '连接哔哩哔哩失败')
      }
      this.check()
      // Favorites need the Bilibili code as well as the HTTP status.
      if (favorite) return response
      if (response.status === 429 || response.status === 412 && (scope !== 'search' || response.headers.get('Retry-After'))) {
        const delay = response.headers.get('Retry-After') || ''
        const wait = Number(delay) * 1000 || Date.parse(delay) - Date.now() || 60000
        this.block(response.status === 429 || delay ? host : scope || host, response.status, false, wait)
      }
      return response
    } finally { this.active.delete(token) }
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
  nav(favorite?: FavoriteStage) {
    return this.get('web-interface/nav', {}, { priority: true, ttl: 600000, group: 'nav', favorite: favorite && 'nav' })
  }
  get(path: string, params: Params = {}, options: Options = {}): Promise<Row> {
    const key = (options.favorite ? 'fav:' + options.favorite + ':' : '') + path + '?' + query(params) + (options.sign ? '#wbi' : '')
    return this.memo(key, options.ttl ?? 60000, () => this.request(path, params, options), options.group)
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
    if (favorite) this.favorites.guard()
    const scope = opts.search ? 'search' : path
    if (opts.search) this.verification.guard()
    const headers: Record<string, string> = { ...web, Accept: 'application/json' }
    if (api) {
      if (path !== 'frontend/finger/spi' && path !== 'web-interface/nav') await this.identifyGuest(favorite)
      const fields = this.session || this.guest
      const cookies = ['SESSDATA','bili_jct','DedeUserID','DedeUserID__ckMd5','buvid3','buvid4']
        .filter(k => safeCookie(fields[k])).map(k => k + '=' + fields[k])
      if (opts.search && this.verification.token) cookies.push('x-bili-gaia-vtoken=' + this.verification.token)
      if (cookies.length) headers.Cookie = cookies.join('; ')
    }
    for (let attempt = 0; ; attempt++) {
      const encoded = opts.sign ? await this.sign(params, favorite) : query(params)
      let res: CodaResponse
      try {
        res = await this.fetch(base + (encoded ? '?' + encoded : ''), {
          headers, timeout: opts.timeout || 5500, ...(opts.form ? { method: 'POST', form: opts.form } : {})
        }, opts.priority, scope, favorite)
        if (!favorite && res.status >= 500) this.fail('network', '哔哩哔哩暂时不可用', res.status)
      } catch (e) {
        if (favorite) {
          if (code(e) === 'network') this.favorites.transport(favorite, 'network')
          throw e
        }
        if (!attempt && api && !opts.form && code(e) === 'network') continue
        throw e
      }
      if (favorite) {
        let body: Row | undefined
        try { body = await res.json() } catch { /* A denial may be an HTML page. */ }
        this.check()
        if (favorite === 'nav' && !this.session && res.ok && body?.code === -101 && body.data?.wbi_img)
          return body.data
        return this.favorites.read(favorite, res, body)
      }
      if (res.status === 401) this.authError()
      if ([403, 412, 418].includes(res.status)) {
        let denied: Row | undefined
        try { denied = await res.json() } catch { /* CDN and rate-limit pages can be HTML */ }
        this.check()
        if (opts.search && needsVerification(denied)) this.verification.require(opts.search, res.status, voucher(denied))
        this.block(scope, res.status, needsVerification(denied))
      }
      if (!res.ok) this.fail(res.status === 404 ? 'not-found' : 'network', '接口请求失败', res.status)
      let body: Row
      try { body = await res.json() } catch { this.fail('network', '接口没有返回 JSON，可能需要网页验证') }
      this.check()
      const status = body?.code
      const data = body?.data ?? body?.result
      if (needsVerification(body)) {
        if (opts.search) this.verification.require(opts.search, status, voucher(body))
        this.block(scope, status, true)
      }
      if (status === -412 || status === -509) this.block(scope, status)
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
    this.verification.close()
    this.cache.clear()
    this.fail('auth-required', '登录已失效，请重新登录')
  }
  private block(scope: string, status: number, verification = false, wait = 60000): never {
    const block = { until: Date.now() + Math.max(1000, wait), status, verification }
    this.blocked.set(scope, block)
    this.explain(block)
  }
  private explain(block: Cooldown): never {
    const { status, verification, until } = block
    if (verification) this.fail('verification-required', '哔哩哔哩要求人机验证，请在官网完成验证后重试', status)
    const reason = [403, 412, 418, -412].includes(status) ? '哔哩哔哩暂时限制访问' : '请求过于频繁'
    this.fail('rate-limited', reason + '，请在 ' + Math.ceil((until - Date.now()) / 1000) + ' 秒后再试', status)
  }
}
