import type { WebPage } from '../sdk/coda'
import { type Client, code, safeCookie, UA } from './client'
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
  private page?: WebPage
  private pass?: { value: string; expires: number }
  private opening?: Promise<string>
  constructor(private api: Client) {}

  get pending() { return this.until > Date.now() || !!this.page }
  get token() { return this.pass && this.pass.expires > Date.now() ? this.pass.value : '' }
  private get apple() { return ['ios', 'macos'].includes(this.api.coda.device.platform) }
  close() {
    this.until = 0
    this.ticket = this.term = ''
    this.pass = undefined
    this.cancelPage()
  }
  cancelPage() {
    void this.page?.close().catch(() => {})
    this.page = undefined
  }
  guard() {
    if (this.pending) this.api.fail('verification-required', this.reason)
  }
  require(term: string, status: number, ticket: string): never {
    this.guard()
    this.pass = undefined
    this.until = Date.now() + 120000
    this.term = term
    this.ticket = ticket
    this.reason = 'B站要求人机验证。请搜索「' + verifyCommand + '」' +
      (this.apple && ticket ? '，或在 Bilibili 网页登录时答题' : '打开官方验证页')
    this.api.coda.ui?.toast?.(this.reason)
    this.api.fail('verification-required', this.reason, status)
  }
  open() {
    if (!this.opening) this.opening = this.present().finally(() => { this.opening = undefined })
    return this.opening
  }
  // The stock Apple host can present an interactive page on its sign-in
  // sheet. Use the same client (guest or signed in) that received the ticket.
  async beforeWebLogin() {
    if (!this.apple || !this.pending || !this.ticket || !this.api.coda.ui?.openPage) return
    if (this.opening) this.api.fail('rate-limited', '请先完成搜索验证')
    if (!await this.solve()) return
    this.api.coda.ui.toast?.('搜索验证已通过。可以继续登录，或关闭登录页重新搜索')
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
      this.ticket = ''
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
    if (!this.apple || !ui?.openWebSession) {
      // Android and Windows allow embedded sessions only inside auth@1.
      if (!ui?.openExternal) api.fail('verification-required', '请在哔哩哔哩官网验证后重新搜索')
      await ui.openExternal(url)
      api.check()
      const message = '请在官网完成验证后重新搜索。浏览器登录状态不会同步到 Coda'
      ui.toast?.(message)
      this.until = 0
      api.fail('verification-required', message)
    }
    const result = await ui.openWebSession({
      title: '哔哩哔哩人机验证', url, userAgent: UA,
      cookies: api.deviceCookies(), finish: { cookie: cookieName, button: '重试搜索' }
    })
    api.check()
    if (!/^https:\/\/search\.bilibili\.com\//i.test(result.url))
      api.fail('verification-required', '请在哔哩哔哩搜索页完成验证')
    const token = result.cookies.find(c => c.name === cookieName &&
      /^\.?(?:search\.)?bilibili\.com$/i.test(c.domain) && safeCookie(c.value))
    if (token) this.pass = { value: token.value, expires: Date.now() + 110000 }
    this.ticket = ''
    this.until = 0
    return term
  }
}
