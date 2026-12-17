import type { Capabilities, Coda, WebPage } from '../sdk/coda'
import { Client, PASSPORT, SITE, code } from './client'
import { verify } from './captcha'

type Auth = NonNullable<Capabilities['auth@1']>
type Recipient = { phone: string; countryCode: string }
type Confirmed = ReturnType<NonNullable<Auth['smsLogin']>>
const source = 'main_web'
const resendSeconds = 60

// Login POSTs have no existing session or CSRF token. Never cache or replay
// either request, including after an ambiguous timeout.
async function request(client: Client, path: 'captcha' | 'web/sms/send' | 'web/login/sms', form?: Record<string, string>) {
  const stage = path === 'captcha' ? 'smsCaptcha' : path === 'web/sms/send' ? 'smsSend' : 'smsLogin'
  const origin = 'https://passport.bilibili.com'
  const res = await client.fetch(PASSPORT + path + (form ? '' : '?source=' + source), {
    headers: { Origin: origin, Referer: origin + '/login', Accept: 'application/json' },
    ...(form ? { method: 'POST', form } : {}), timeout: 10000
  }, false, stage)
  return { data: await client.read(stage, res), headers: res.headers }
}

export function smsAuth(coda: Coda, begin: () => Client,
  confirm: (client: Client, cookies: string[], url: string) => Confirmed) {
  let pending: { client: Client; recipient: string; key: string; expires: number } | undefined
  let busy: Client | undefined
  let page: WebPage | undefined
  let resendAt = 0
  function cancel() {
    pending = busy = undefined
    if (page) void page.close().catch(() => {})
    page = undefined
  }
  function recipient({ countryCode, phone }: Recipient) {
    if (typeof phone !== 'string' || typeof countryCode !== 'string' || !/^[1-9]\d{0,3}$/.test(countryCode) ||
      !(countryCode === '86' ? /^1[3-9]\d{9}$/ : /^\d{4,15}$/).test(phone))
      throw coda.sources.error('invalid-argument', '请核对手机号码和区号')
    if (busy) throw coda.sources.error('rate-limited', '正在处理短信登录，请勿重复提交')
    return countryCode + ':' + phone
  }

  const binding = (key: string, number: string) => coda.crypto.sha256(key + ':' + number, 'hex')
  const methods: Pick<Auth, 'sendSmsCode' | 'smsLogin'> = {
    async sendSmsCode({ countryCode, phone }) {
      const number = recipient({ countryCode, phone })
      if (Date.now() < resendAt) throw coda.sources.error('rate-limited', '请稍候再获取验证码')
      const client = begin()
      busy = client
      try {
        const challenge = await request(client, 'captcha')
        const proof = await verify(client, challenge.data, active => { page = active })
        client.check()
        page = undefined
        resendAt = Date.now() + resendSeconds * 1000
        const { data } = await request(client, 'web/sms/send', {
          source, cid: countryCode, tel: phone, go_url: SITE, ...proof
        })
        client.check()
        pending = { client, recipient: binding(data.captcha_key, number), key: data.captcha_key,
          expires: Date.now() + 300000 }
        return { resendSeconds }
      } finally {
        if (busy === client) { busy = undefined; page = undefined }
      }
    },
    async smsLogin({ countryCode, phone, code: otp }) {
      const number = recipient({ countryCode, phone })
      if (!pending || pending.expires <= Date.now()) {
        pending = undefined
        throw coda.sources.error('code-expired', '请先获取短信验证码')
      }
      const { client, recipient: expected, key } = pending
      if (binding(key, number) !== expected) client.fail('code-expired', '区号或手机号已更改，请重新获取验证码')
      if (typeof otp !== 'string' || !/^\d{6}$/.test(otp)) client.fail('invalid-code', '请输入 6 位短信验证码')
      busy = client
      try {
        const { data, headers } = await request(client, 'web/login/sms', {
          source, cid: countryCode, tel: phone, code: otp, captcha_key: key, go_url: SITE
        })
        client.check()
        pending = undefined
        return await confirm(client, headers.getSetCookie(), data.url)
      } catch (e) {
        if (busy === client && ['code-expired', 'verification-required'].includes(code(e) || '')) pending = undefined
        throw e
      } finally { if (busy === client) busy = undefined }
    }
  }
  return { methods: typeof coda.ui?.openPage === 'function' ? methods : {}, cancel }
}
