import type { WebPage } from '../sdk/coda'
import { type Client, code, safeCookie, UA } from './client'
import { details, diagnosticText, type Diagnostics } from './access'
import { verify } from './captcha'

export const verifyCommand = 'B站验证'
const cookieName = 'x-bili-gaia-vtoken'

// Search can run in the background for lyrics and audio matching. Only
// user actions may present a verification page. Tickets stay in this client.
export class SearchVerification {
  private until = 0
  private term = ''
  private ticket = ''
  private reason = ''
  private diagnostics: Diagnostics = { stage: 'search' }
  private page?: WebPage
  private pass?: { value: string; expires: number }
  private opening?: Promise<string>
  constructor(private api: Client) {}

  get supported() {
    const ui = this.api.coda.ui
    return typeof ui?.openPage === 'function' || (this.apple && typeof ui?.openWebSession === 'function')
  }
  get pending() { return !!this.ticket && (this.until > Date.now() || !!this.page) }
  get token() { return this.pass && this.pass.expires > Date.now() ? this.pass.value : '' }
  private get apple() { return ['ios', 'macos'].includes(this.api.coda.device.platform) }
  close() {
    this.until = 0
    this.ticket = this.term = ''
    this.pass = undefined
    this.cancelPage()
  }
  private cancelPage() {
    void this.page?.close().catch(() => {})
    this.page = undefined
  }
  guard() {
    if (this.until > Date.now() || this.page)
      throw this.api.coda.sources.error('verification-required', this.reason, details(this.diagnostics))
    this.ticket = this.term = ''
  }
  require(term: string, diagnostics: Diagnostics, ticket: string): never {
    this.guard()
    this.pass = undefined
    this.until = Date.now() + 120000
    this.term = term
    this.ticket = ticket
    this.diagnostics = diagnostics
    this.reason = '搜索需要人机验证。输入「' + verifyCommand + '」可检查宿主能否显示本次验证页' + diagnosticText(diagnostics)
    try { this.api.coda.ui?.toast?.(this.reason) } catch { /* No UI in background calls. */ }
    throw this.api.coda.sources.error('verification-required', this.reason, details(diagnostics))
  }
  private unsupported(): never {
    this.term = this.ticket = ''
    this.reason = '当前宿主不允许在搜索中打开验证页，请稍后再试' + diagnosticText(this.diagnostics)
    try { this.api.coda.ui?.toast?.(this.reason) } catch { /* Host UI unavailable. */ }
    throw this.api.coda.sources.error('verification-required', this.reason, details(this.diagnostics))
  }
  open() {
    if (!this.opening) this.opening = this.present().finally(() => { this.opening = undefined })
    return this.opening
  }
  private async solve() {
    const api = this.api, ticket = this.ticket
    let started = false
    try {
      const proof = await verify(api, async () => {
        started = true
        return api.gaia('register', { v_voucher: ticket })
      }, page => { this.page = page })
      if (this.ticket !== ticket || !this.page) api.fail('cancelled', '已取消验证')
      const result = await api.gaia('validate', proof)
      if (this.ticket !== ticket || !this.page) api.fail('cancelled', '已取消验证')
      if (result.is_valid !== 1 || !safeCookie(proof.token))
        api.fail('verification-required', '验证未通过，请重试')
      this.pass = { value: proof.token, expires: Date.now() + 110000 }
      this.until = 0
      this.term = this.ticket = ''
      return true
    } catch (e) {
      api.check()
      if (!started && ['unavailable', 'permission-denied', 'unsupported'].includes(code(e) || '')) return false
      throw e
    } finally { this.page = undefined }
  }
  private async present() {
    const api = this.api
    api.check()
    if (this.page) api.fail('rate-limited', '请先完成搜索验证')
    if (!this.pending) api.fail('unavailable', '没有待处理的验证，请重新搜索')
    const { ui } = api.coda
    const term = this.term
    if (this.ticket && typeof ui?.openPage === 'function' && await this.solve()) return term
    const keyword = term.replace(/^(?:音乐|全站|music|all)[:：]\s*/i, '')
    const url = 'https://search.bilibili.com/all?keyword=' + encodeURIComponent(keyword)
    if (!this.apple || !ui?.openWebSession) this.unsupported()
    const result = await ui.openWebSession({
      title: '哔哩哔哩人机验证', url, userAgent: UA,
      cookies: api.deviceCookies(), finish: { cookie: cookieName, button: '完成验证' }
    }).catch(e => {
      api.check()
      if (['unavailable', 'permission-denied', 'unsupported'].includes(code(e) || '')) this.unsupported()
      throw e
    })
    api.check()
    if (!/^https:\/\/search\.bilibili\.com\//i.test(result.url))
      api.fail('verification-required', '请在哔哩哔哩搜索页完成验证')
    const token = result.cookies.find(c => c.name === cookieName &&
      /^\.?(?:search\.)?bilibili\.com$/i.test(c.domain) && safeCookie(c.value))
    if (!token) return api.fail('verification-required', '未取得本次搜索的验证结果，请稍后再试')
    this.pass = { value: token.value, expires: Date.now() + 110000 }
    this.term = this.ticket = ''
    this.until = 0
    return term
  }
}
