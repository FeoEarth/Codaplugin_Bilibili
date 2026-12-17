import type { Capabilities, Coda, Profile } from '../sdk/coda'
import { Client, QR, code, numberId, safeCookie, type Credentials } from './client'
import { Access } from './access'
import { smsAuth } from './sms'
import { image, text } from './tracks'

function account(api: Client, pairs: Iterable<[string, string]>) {
  const fields: Credentials = {}
  const allowed = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'buvid3', 'buvid4']
  for (const [k, v] of pairs) if (allowed.includes(k) && safeCookie(v)) fields[k] = v
  if (!fields.SESSDATA || !/^[0-9a-f]{32}$/i.test(fields.bili_jct))
    api.fail('auth-required', '未取得完整登录凭证，请完成登录后再试')
  return fields
}

export function auth(coda: Coda, replace: (session?: Credentials) => void) {
  const access = new Access(coda)
  let flow: Client | undefined
  let qrKey = ''
  function cancel() {
    sms.cancel()
    flow?.dispose()
    flow = undefined
    qrKey = ''
  }
  function begin() {
    cancel()
    return flow = new Client(coda, undefined, access)
  }
  const inspector = new Client(coda)
  function restored(input: Credentials) {
    const fields = account(inspector, Object.entries(input))
    if (!numberId(input.userid) || input.userid !== fields.DedeUserID)
      inspector.fail('auth-required', '请重新登录哔哩哔哩')
    return { ...fields, userid: input.userid }
  }
  // Profile, membership and validation may arrive together. Reuse the check
  // and its cooldown for these credentials only. Never cache a login verdict.
  let checks: { key: string; access: Access } | undefined
  function inspect(fields: Credentials) {
    const key = coda.crypto.sha256([fields.SESSDATA, fields.bili_jct, fields.DedeUserID].join(':'))
    if (!checks || checks.key !== key) checks = { key, access: new Access(coda, true) }
    const gate = checks.access
    return inspector.memo('account:' + key, 0, () => inspectAccount(fields, gate))
  }
  async function inspectAccount(fields: Credentials, gate: Access) {
    const client = new Client(coda, fields, gate)
    try {
      const info = await client.get('web-interface/nav', {}, { priority: true, stage: 'account' })
      const userId = numberId(info.mid)
      if (!userId)
        client.fail('invalid-response', '未取得完整账号信息，请稍后再试')
      if (fields.DedeUserID && fields.DedeUserID !== userId)
        client.fail('auth-required', '账号核对失败，请重新登录')
      const profile: Profile = { userId, nickname: text(info.uname), avatarUrl: image(info.face), vipType: info.vipType }
      const isMember = info.vipStatus === 1
      return { profile, isMember, name: isMember ? 'VIP会员' : '非会员' }
    } finally { client.dispose() }
  }
  async function confirm(client: Client, fields: Credentials) {
    client.check()
    const { profile } = await inspect(fields)
    client.check()
    cancel()
    return {
      credentials: { ...fields, DedeUserID: profile.userId, userid: profile.userId },
      nickname: profile.nickname
    }
  }

  function passport(client: Client, cookies: string[], url: string) {
    const pairs: [string, string][] = []
    for (const pair of cookies) {
      const i = pair.indexOf('=')
      if (i > 0) pairs.push([pair.slice(0, i), pair.slice(i + 1).split(';')[0]])
    }
    // Some hosts coalesce Set-Cookie. Only accept the official callback's
    // fields, never navigate to it or log the URL.
    if (/^https:\/\/(?:passport|www)\.bilibili\.com\//i.test(url)) {
      const params = new URLSearchParams(url.split('?')[1]?.split('#')[0] || '')
      params.forEach((value, name) => {
        if (!pairs.some(([k]) => k === name)) pairs.push([name, name === 'SESSDATA' ? encodeURIComponent(value) : value])
      })
    }
    return confirm(client, account(client, pairs))
  }
  const sms = smsAuth(coda, begin, passport)

  const capability: NonNullable<Capabilities['auth@1']> = {
    ...sms.methods,
    qrChannels: [{ id: 'bilibili', name: '哔哩哔哩', prompt: '用哔哩哔哩客户端扫码登录' }],
    async createQr() {
      const client = begin()
      const { qrcode_key: key, url } = await client.get(QR + 'generate', {}, { ttl: 0 })
      if (!/^[\w-]{8,128}$/.test(key) || !/^https:\/\/(?:account|passport)\.bilibili\.com\//.test(url))
        client.fail('network', '登录二维码无效')
      client.check()
      qrKey = key
      return { key, url }
    },
    async checkLogin(key) {
      const client = flow
      if (!client || !key || key !== qrKey) return { status: 'expired' }
      return client.memo('poll', 0, async () => {
        let cookies: string[] = []
        const data = await client.get(QR + 'poll', { qrcode_key: key }, {
          ttl: 0, receive(res) { cookies = res.headers.getSetCookie() }
        })
        client.check()
        switch (data.code) {
          case 86101: return { status: 'waiting' as const }
          case 86090: return { status: 'scanned' as const }
          case 86038: cancel(); return { status: 'expired' as const }
          case 0: return { status: 'confirmed' as const, ...await passport(client, cookies, data.url) }
          default: return { status: 'error' as const, message: '扫码登录失败，请刷新二维码' }
        }
      })
    },
    async cancelQr(key) { if (key && key === qrKey) cancel() },
    async cancelLogin() { cancel() },
    async restoreSession(input) {
      cancel()
      try { replace(input && Object.keys(input).length ? restored(input) : undefined) }
      catch (e) { replace(); throw e }
    },
    async logout() { cancel(); checks = undefined; replace() },
    async getProfile(input) { return (await inspect(restored(input))).profile },
    async getMembership(input) { return inspect(restored(input)) },
    async validate(input) {
      try { await inspect(restored(input)); return 'valid' }
      catch (e) { return code(e) === 'auth-required' ? 'invalid' : 'unknown' }
    }
  }
  if (typeof coda.ui?.openWebSession === 'function') capability.webLogin = async () => {
    const client = begin()
    client.check()
    const result = await coda.ui.openWebSession({
      // The mobile page opens on SMS with Bilibili's own region selector.
      // Desktop user agents are otherwise redirected to the password form.
      url: 'https://passport.bilibili.com/h5-app/passport/login', title: '哔哩哔哩 · 手机号登录与区号选择',
      userAgent: ['ios', 'macos'].includes(coda.device.platform)
        ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
        : 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Mobile Safari/537.36',
      // The Android and Windows hosts return only the named cookies.
      finish: { cookie: ['SESSDATA', 'bili_jct', 'DedeUserID'] }
    })
    client.check()
    if (!/^https:\/\/(?:[\w-]+\.)*bilibili\.com(?:\/|$)/i.test(result.url))
      client.fail('auth-required', '登录页面未返回哔哩哔哩')
    const pairs = result.cookies.filter(c => /^\.?(?:(?:passport|www)\.)?bilibili\.com$/i.test(c.domain))
      .map(c => [c.name, c.value] as [string, string])
    return confirm(client, account(client, pairs))
  }
  return { capability, close() { cancel(); inspector.dispose() } }
}
