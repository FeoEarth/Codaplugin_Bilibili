import type { Coda, CodaResponse } from '../sdk/coda'
import type { Row } from './client'

// Only fixed labels and numeric codes can reach diagnostics and cooldowns.
const favorites = {
  created: '自建列表', collected: '订阅列表', covers: '封面', contents: '内容',
  playback: '播放列表', video: '视频详情', collection: '合集', device: '设备信息',
  nav: '签名信息', create: '新建', rename: '改名', delete: '删除', update: '更新收藏'
}
const stages = {
  ...favorites, search: '搜索', suggestions: '搜索建议', gaia: '搜索验证',
  smsCaptcha: '短信安全验证', smsSend: '发送短信', smsLogin: '短信登录', qr: '扫码登录',
  account: '账号核对', sign: '签名信息', fingerprint: '设备信息', artist: 'UP 主',
  albums: '合集与系列', related: '相关音乐', recommendations: '音乐区推荐', charts: '热歌榜',
  comments: '评论', lyrics: '歌词', audio: '音频解析', view: '视频详情', cards: '视频信息',
  shortLink: '短链接', media: '媒体文件', api: '平台接口'
}
export type FavoriteStage = keyof typeof favorites
export type Stage = keyof typeof stages
export interface Diagnostics { stage: Stage; httpStatus?: number; biliCode?: number }
type Failure = Diagnostics & { code: string; reason: string; until?: number }

export function stageOf(path: string): Stage {
  if (path.startsWith('v2/reply')) return 'comments'
  if (path.startsWith('gaia-vgate/')) return 'gaia'
  if (path.startsWith('copyright-music-publicity/')) return 'charts'
  if (path.includes('/qrcode/')) return 'qr'
  if (path.includes('s.search.bilibili.com/')) return 'suggestions'
  if (path.startsWith('space/') || path === 'web-interface/card') return 'artist'
  if (path.startsWith('polymer/web-space/') || path === 'series/archives') return 'albums'
  switch (path) {
    case 'web-interface/search/type': return 'search'
    case 'frontend/finger/spi': return 'fingerprint'
    case 'web-interface/nav': return 'sign'
    case 'web-interface/region/feed/rcmd': return 'recommendations'
    case 'web-interface/archive/related': return 'related'
    case 'player/wbi/playurl': return 'audio'
    case 'player/wbi/v2': return 'lyrics'
    case 'web-interface/view': return 'view'
    case 'article/cards': return 'cards'
    default: return 'api'
  }
}

function retryDelay(response: CodaResponse) {
  const value = response.headers.get('Retry-After')?.trim()
  if (!value) return 0
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(ms) && ms > 0 ? ms : 0
}

function challenge(body: Row | undefined, code: number | undefined) {
  const rows = [body, body?.data, body?.result]
  const urls = rows.flatMap(row => [row?.verify_url, row?.captcha_url])
  const entry = urls.some(url => typeof url === 'string' &&
    /^https:\/\/(?:passport|www)\.bilibili\.com\/(?:[\w-]+\/)*(?:captcha|verify|safecenter|gaia)(?:[/?#]|$)/i.test(url) &&
    !/[\s\\]/.test(url))
  const prompt = code !== 0 && typeof body?.message === 'string' &&
    /(?:请|需要)(?:先)?(?:完成|进行|通过)?(?:人机验证|安全验证|验证码校验)|请(?:先)?完成验证/.test(body.message)
  const ticket = rows.map(row => row?.v_voucher).find(v => typeof v === 'string' && v.trim())
  const required = code === -105 || entry || prompt || !!ticket || rows.some(row =>
    [row?.need_captcha, row?.need_verify].some(value => value === true || value === 1))
  return { required, entry, ticket }
}

function scope(stage: Stage) {
  if (stage in favorites) return 'favorites'
  if (stage.startsWith('sms')) return 'sms'
  return stage
}

export function details({ stage, httpStatus, biliCode }: Diagnostics) {
  return { stage, ...(httpStatus == null ? {} : { httpStatus, status: httpStatus }),
    ...(biliCode == null ? {} : { biliCode }),
    // Android's log exporter accepts only small numeric business codes in details.code.
    ...(biliCode != null && Math.abs(biliCode) <= 999 ? { code: biliCode } : {}) }
}

export function diagnosticText({ stage, httpStatus, biliCode }: Diagnostics) {
  const parts = [stages[stage]]
  if (httpStatus != null) parts.push('HTTP ' + httpStatus)
  if (biliCode != null) parts.push('B站 ' + biliCode)
  return '（' + parts.join(' · ') + '）'
}

export class Access {
  private paused = new Map<string, Failure>()
  constructor(private coda: Coda, private signedIn = false) {}

  guard(stage: Stage, key = scope(stage)) {
    const issue = this.paused.get(key)
    if (issue?.until && issue.until > Date.now()) this.report(issue)
    if (issue) this.paused.delete(key)
  }

  private report(issue: Failure, notify = false): never {
    const { stage, code, reason, until } = issue
    const wait = until && code === 'rate-limited'
      ? '，请在 ' + Math.max(1, Math.ceil((until - Date.now()) / 1000)) + ' 秒后再试' : ''
    const message = (stage in favorites ? '收藏夹' : '') + reason + wait + diagnosticText(issue)
    // Android and Windows replace some plugin errors with a generic sign-in prompt.
    if (notify && ['android', 'windows'].includes(this.coda.device.platform)) {
      try { this.coda.ui?.toast?.(message) } catch { /* UI may be denied during sync. */ }
    }
    // The Android exporter otherwise collapses both cases to "other".
    // Keep the precise category in details and leave CDN routing errors internal.
    if (String(this.coda.device.platform) === 'android' && stage !== 'media' &&
        (code === 'risk-control' || code === 'csrf-failed')) {
      throw this.coda.sources.error(code === 'risk-control' ? 'refused' : 'rejected', message,
        { ...details(issue), category: code })
    }
    throw this.coda.sources.error(code, message, details(issue))
  }

  transport(stage: Stage, code: 'network' | 'permission-denied' | 'rate-limited'): never {
    const reason = { 'permission-denied': '访问被宿主阻止，请检查插件权限',
      'rate-limited': '请求较多，请稍后重试', network: '连接失败，请稍后再试' }[code]
    this.report({ stage, code, reason })
  }

  // API responses, including denials, are parsed once. A raw media request
  // has no Bilibili envelope and is throttled only for that CDN host.
  read(stage: Stage, res: CodaResponse, body?: Row,
    onTicket?: (ticket: string, diagnostics: Diagnostics) => void, key = scope(stage)): Row {
    const httpStatus = res.status
    const raw = body?.code
    const biliCode = Number.isSafeInteger(raw) && Math.abs(raw) < 1e9 ? Number(raw)
      : typeof raw === 'string' && /^-?\d{1,9}$/.test(raw) ? Number(raw) : undefined
    const delay = retryDelay(res)
    const diagnostics = { stage, httpStatus, biliCode }
    const fail = (code: string, reason: string, pause = 0): never => {
      const issue: Failure = { ...diagnostics, code, reason }
      const previous = this.paused.get(key)?.until || 0
      if (pause) {
        issue.until = Date.now() + Math.max(pause, delay)
        if (issue.until > previous) this.paused.set(key, issue)
      }
      this.report(issue, !!pause && previous <= Date.now() && stage !== 'media')
    }
    const data = body?.data ?? body?.result
    const message = typeof body?.message === 'string' ? body.message : ''
    if (biliCode === -111) fail('csrf-failed', '请求校验失败，请稍后再试', 30000)
    if (httpStatus === 429 || biliCode === -509 || biliCode === -799)
      fail('rate-limited', '请求过于频繁', delay || 60000)
    const { required, entry, ticket } = challenge(body, biliCode)
    if (required) {
      if (stage === 'search' && ticket) onTicket?.(ticket, diagnostics)
      const interactive = ['ios', 'macos'].includes(this.coda.device.platform) &&
        typeof this.coda.ui?.openWebSession === 'function'
      const hint = stage === 'search' && ticket ? '当前宿主无法使用本次搜索验证凭据，请稍后再试'
        : !entry ? 'B站未提供可直接打开的官方验证入口，请稍后再试'
        : !interactive ? '当前宿主不支持在此处打开验证页，请稍后再试'
        : '若 Coda 显示本次 B 站官方验证页，请手动完成后再刷新。插件无法同步外部浏览器的验证结果'
      fail('verification-required', '需要人机验证。' + hint, 60000)
    }
    if (biliCode !== 0 && /(?:请求|访问|操作|发送)(?:过于|太)?频繁/.test(message))
      fail('rate-limited', '请求过于频繁', delay || 60000)
    if (delay && [403, 412, 418, 503].includes(httpStatus))
      fail('rate-limited', '请求暂时受限', delay)
    // Bilibili includes the public signing key even in the guest nav envelope.
    if (!this.signedIn && biliCode === -101 && res.ok && (stage === 'sign' || stage === 'nav') && data?.wbi_img) return data
    if (biliCode === -101 && (res.ok || httpStatus === 401))
      fail('auth-required', this.signedIn ? '登录状态已失效，请重新登录' : '本次请求需要登录', 30000)
    if (biliCode === -10403 || biliCode === 6002003) fail('region-blocked', '当前地区或账号无法访问')
    if ([403, 412, 418].includes(httpStatus) || [-352, -401, -412, -403].includes(biliCode ?? 0) ||
        (biliCode !== 0 && /风控|访问受限|请求被拦截/.test(message)) ||
        (res.ok && !body && /html/i.test(res.headers.get('Content-Type') || '')))
      fail('risk-control', '访问受限，B站未说明具体原因，请稍后再试', 60000)
    if (httpStatus === 401) fail(stage === 'account' ? 'unauthorized' : 'auth-required', '本次请求未获授权，请检查账号或重新登录', 30000)
    if (httpStatus === 404 || [-404, 62002, 62004].includes(biliCode ?? 0))
      fail('not-found', '内容不存在或已下架')
    if (!res.ok || biliCode == null) fail('network', '响应异常，请稍后再试')
    if (stage === 'account' && biliCode === 0) {
      if (data?.isLogin === false) fail('auth-required', '登录状态已失效，请重新登录', 30000)
      if (data?.isLogin !== true) fail('invalid-response', '未取得完整账号信息，请稍后再试')
    }
    if (stage.startsWith('sms') && biliCode !== 0) {
      if (/次数.*上限|超过.*次数/.test(message)) fail('rate-limited', '操作过于频繁', delay || 60000)
      if (stage === 'smsLogin') {
        if (/过期|失效|超时|重新获取/.test(message)) fail('code-expired', '验证码已失效，请重新获取')
        if (/验证码|校验码/.test(message)) fail('invalid-code', '验证码不正确，请核对后重试')
      }
      if (/号码|手机格式/.test(message)) fail('invalid-argument', '请核对手机号码和区号')
      fail('rejected', '短信请求未获确认，请稍后再试')
    }
    if (biliCode !== 0) fail('unavailable', '请求失败，请稍后再试')
    if (stage === 'smsSend' && (typeof data?.captcha_key !== 'string' || !data.captcha_key || data.captcha_key.length > 2048))
      fail('invalid-response', '哔哩哔哩未确认发码，请稍后再试')
    if (stage === 'smsLogin' && data?.status !== 0)
      fail('rejected', '哔哩哔哩未确认登录，请稍后再试')
    if (stage === 'smsCaptcha' && !data) fail('invalid-response', '未取得短信安全验证信息')
    // A missing list must not replace an existing library with an empty one.
    const incomplete = (rows: unknown, count: unknown) => Array.isArray(rows)
      ? rows.length === 0 && (Number(count) > 0 || data?.has_more)
      : !(rows === null && count === 0 && !data?.has_more)
    if (['created', 'collected', 'covers'].includes(stage) && incomplete(data?.list, data?.count))
      fail('invalid-response', '列表不完整，请稍后再试')
    // A resource page needs its requested ID and page number to distinguish
    // an empty folder from a missing page. Keep the diagnostics for that check.
    if (stage === 'contents') return { ...data, diagnostics }
    return data ?? {}
  }
}
