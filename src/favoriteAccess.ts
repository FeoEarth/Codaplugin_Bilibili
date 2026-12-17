import type { Coda, CodaResponse } from '../sdk/coda'
import type { Row } from './client'

// Fixed labels only. A path, a folder name, the response body and verification
// material must never become part of an error or a cooldown entry.
const stages = {
  created: '自建列表', collected: '订阅列表', covers: '封面', contents: '内容',
  playback: '播放列表', video: '视频详情', collection: '合集', device: '设备信息',
  nav: '签名信息', create: '新建', rename: '改名', delete: '删除', update: '更新收藏'
}
export type FavoriteStage = keyof typeof stages
type Failure = {
  stage: FavoriteStage
  code: string
  reason: string
  httpStatus?: number
  biliCode?: number
  until?: number
}

function retryDelay(response: CodaResponse) {
  const value = response.headers.get('Retry-After')?.trim()
  if (!value) return 0
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return Number.isFinite(ms) && ms > 0 ? ms : 0
}

// Only inspect explicit challenge fields. A voucher is not a navigable
// entry. Never echo, store or open a URL supplied in an API response.
function challenge(body: Row | undefined, code: number | undefined) {
  const rows = [body, body?.data, body?.result]
  const urls = rows.flatMap(row => [row?.verify_url, row?.captcha_url])
  const entry = urls.some(url => typeof url === 'string' &&
    /^https:\/\/(?:passport|www)\.bilibili\.com\/(?:[\w-]+\/)*(?:captcha|verify|safecenter|gaia)(?:[/?#]|$)/i.test(url) &&
    !/[\s\\]/.test(url))
  const prompt = code !== 0 && typeof body?.message === 'string' &&
    /(?:请|需要)(?:先)?(?:完成|进行|通过)?(?:人机验证|安全验证|验证码校验)|请(?:先)?完成验证|验证码错误/.test(body.message)
  const required = code === -105 || entry || prompt || rows.some(row =>
    (typeof row?.v_voucher === 'string' && !!row.v_voucher.trim()) ||
    [row?.need_captcha, row?.need_verify].some(value => value === true || value === 1))
  return { required, entry }
}

export class FavoriteAccess {
  private paused?: Failure
  constructor(private coda: Coda) {}

  guard() {
    if (this.paused?.until && this.paused.until > Date.now()) this.report(this.paused)
    this.paused = undefined
  }

  private report(failure: Failure, notify = false): never {
    const { stage, code, reason, httpStatus, biliCode, until } = failure
    const diagnostics = [stages[stage]]
    if (httpStatus != null) diagnostics.push('HTTP ' + httpStatus)
    if (biliCode != null) diagnostics.push('B站 ' + biliCode)
    const wait = until && code === 'rate-limited'
      ? '，请在 ' + Math.max(1, Math.ceil((until - Date.now()) / 1000)) + ' 秒后再试' : ''
    const message = '收藏夹' + reason + wait + '（' + diagnostics.join(' · ') + '）'
    // Some hosts replace plugin messages with a generic sign-in suggestion.
    if (notify && ['android', 'windows'].includes(this.coda.device.platform)) {
      try { this.coda.ui?.toast?.(message) } catch { /* UI may be denied during sync. */ }
    }
    throw this.coda.sources.error(code, message, {
      stage, ...(httpStatus == null ? {} : { httpStatus, status: httpStatus }),
      ...(biliCode == null ? {} : { biliCode })
    })
  }

  limited(stage: FavoriteStage, until?: number, httpStatus?: number): never {
    this.report({ stage, code: 'rate-limited', reason: '请求过于频繁', until, httpStatus })
  }

  transport(stage: FavoriteStage, code: 'auth-required' | 'network' | 'permission-denied'): never {
    if (code === 'permission-denied') this.report({ stage, code, reason: '访问被宿主阻止，请检查插件权限' })
    if (code === 'auth-required') this.report({ stage, code, reason: '登录状态已失效，请重新登录' })
    this.report({ stage, code: 'network', reason: '连接失败，请稍后再试' })
  }

  read(stage: FavoriteStage, res: CodaResponse, body?: Row): Row {
    const httpStatus = res.status
    const raw = body?.code
    const biliCode = Number.isSafeInteger(raw) && Math.abs(raw) < 1e9 ? Number(raw)
      : typeof raw === 'string' && /^-?\d{1,9}$/.test(raw) ? Number(raw) : undefined
    const delay = retryDelay(res)
    const fail = (code: string, reason: string, pause = 0): never => {
      const issue: Failure = { stage, code, reason, httpStatus, biliCode }
      const notify = !!pause && (!this.paused?.until || this.paused.until <= Date.now())
      if (pause) {
        issue.until = Date.now() + Math.max(pause, delay)
        if (!this.paused?.until || issue.until > this.paused.until) this.paused = issue
      }
      this.report(issue, notify)
    }
    const data = body?.data ?? body?.result
    if (httpStatus === 401 || biliCode === -101)
      fail('auth-required', '登录状态已失效，请重新登录', 30000)
    if (biliCode === -111)
      fail('csrf-failed', '请求校验失败，请检查登录状态后再试', 30000)
    if (httpStatus === 429 || biliCode === -509 || biliCode === -799)
      fail('rate-limited', '请求过于频繁', delay || 60000)
    const { required, entry } = challenge(body, biliCode)
    if (required) {
      const interactive = ['ios', 'macos'].includes(this.coda.device.platform) &&
        typeof this.coda.ui?.openWebSession === 'function'
      const hint = !entry ? 'B站未提供可直接打开的官方验证入口，请稍后再试'
        : !interactive ? '当前宿主不支持在收藏夹中打开验证页，请稍后再试'
        : '若 Coda 显示本次 B 站官方验证页，请手动完成后再刷新。插件无法同步外部浏览器的验证结果'
      fail('verification-required', '需要人机验证。' + hint, 60000)
    }
    if (biliCode !== 0 && typeof body?.message === 'string' && /(?:请求|访问|操作)(?:过于|太)频繁/.test(body.message))
      fail('rate-limited', '请求过于频繁', delay || 60000)
    if (delay && [403, 412, 418, 503].includes(httpStatus))
      fail('rate-limited', '请求暂时受限', delay)
    if ([403, 412, 418].includes(httpStatus) || [-352, -401, -412, -403].includes(biliCode ?? 0) ||
        (res.ok && !body && /html/i.test(res.headers.get('Content-Type') || '')))
      fail('risk-control', '访问受限，B站未说明具体原因，请稍后再试', 60000)
    if (httpStatus === 404 || [-404, 62002, 62004].includes(biliCode ?? 0))
      fail('not-found', '内容不存在或已下架')
    if (!res.ok || biliCode == null) fail('network', '响应异常，请稍后再试')
    if (biliCode === -10403 || biliCode === 6002003) fail('region-blocked', '当前地区或账号无法访问')
    if (biliCode !== 0) fail('unavailable', '请求失败，请稍后再试')
    // Never let a missing list replace an existing library with an empty one.
    const incomplete = (rows: unknown, count: unknown) => Array.isArray(rows)
      ? rows.length === 0 && (Number(count) > 0 || data?.has_more)
      : !(rows === null && count === 0 && !data?.has_more)
    if (['created', 'collected', 'covers'].includes(stage) && incomplete(data?.list, data?.count))
      fail('invalid-response', '列表不完整，请稍后再试')
    if (stage === 'contents' && incomplete(data?.medias, data?.info?.media_count))
      fail('invalid-response', '内容不完整，请稍后再试')
    return data ?? {}
  }
}
