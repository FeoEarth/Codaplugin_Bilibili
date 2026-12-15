import type { Capabilities, Coda, Profile } from '../sdk/coda'
import { Client, PASSPORT, code, numberId, safeCookie, type Credentials } from './client'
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
  let flow: Client | undefined
  let qrKey = ''
  function cancel() {
    flow?.dispose()
    flow = undefined
    qrKey = ''
  }
  function begin() {
    cancel()
    return flow = new Client(coda)
  }
  const inspector = new Client(coda)
  function restored(input: Credentials) {
    const fields = account(inspector, Object.entries(input))
    if (!numberId(input.userid) || input.userid !== fields.DedeUserID)
      inspector.fail('auth-required', '请重新登录哔哩哔哩')
    return { ...fields, userid: input.userid }
  }
  async function inspect(fields: Credentials) {
    const client = new Client(coda, fields)
    try {
      const info = await client.nav()
      const userId = numberId(info.mid)
      if (!info.isLogin || !userId || (fields.DedeUserID && fields.DedeUserID !== userId))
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

  const capability: NonNullable<Capabilities['auth@1']> = {
    qrChannels: [{ id: 'bilibili', name: '哔哩哔哩', prompt: '用哔哩哔哩客户端扫码登录' }],
    async createQr() {
      const client = begin()
      const { qrcode_key: key, url } = await client.get(PASSPORT + 'generate', {}, { ttl: 0 })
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
        const pairs: [string, string][] = []
        const data = await client.get(PASSPORT + 'poll', { qrcode_key: key }, {
          ttl: 0, receive(res) {
            for (const pair of res.headers.getSetCookie()) {
              const i = pair.indexOf('=')
              if (i > 0) pairs.push([pair.slice(0, i), pair.slice(i + 1).split(';')[0]])
            }
          }
        })
        client.check()
        switch (data.code) {
          case 86101: return { status: 'waiting' as const }
          case 86090: return { status: 'scanned' as const }
          case 86038: cancel(); return { status: 'expired' as const }
          case 0: {
            // Some hosts coalesce Set-Cookie. Read only the official callback's
            // fields, never navigate to it or log its URL.
            if (/^https:\/\/(?:passport|www)\.bilibili\.com\//i.test(data.url)) {
              const params = new URLSearchParams(data.url.split('?')[1]?.split('#')[0] || '')
              params.forEach((value, name) => {
                if (!pairs.some(([k]) => k === name)) pairs.push([name, name === 'SESSDATA' ? encodeURIComponent(value) : value])
              })
            }
            return { status: 'confirmed' as const, ...await confirm(client, account(client, pairs)) }
          }
          default: return { status: 'error' as const, message: '扫码登录失败，请刷新二维码' }
        }
      })
    },
    async cancelQr(key) { if (key === qrKey) cancel() },
    async cancelLogin() { cancel() },
    async restoreSession(input) {
      cancel()
      try { replace(input && Object.keys(input).length ? restored(input) : undefined) }
      catch (e) { replace(); throw e }
    },
    async logout() { cancel(); replace() },
    async getProfile(input) { return (await inspect(restored(input))).profile },
    async getMembership(input) { return inspect(restored(input)) },
    async validate(input) {
      try { await inspect(restored(input)); return 'valid' }
      catch (e) { return code(e) === 'auth-required' ? 'invalid' : 'unknown' }
    }
  }
  if (typeof coda.ui?.openWebSession === 'function') capability.webLogin = async () => {
    const client = begin()
    const result = await coda.ui.openWebSession({
      url: 'https://passport.bilibili.com/login', title: '登录哔哩哔哩',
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
