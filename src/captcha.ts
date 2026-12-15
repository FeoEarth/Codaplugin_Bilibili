import type { WebPage } from '../sdk/coda'
import { Client, code, type Row } from './client'

// Only the public challenge crosses into the isolated page. The passport
// token, phone, SMS code and Bilibili cookies stay outside the widget.
const widget = `
return new Promise(resolve => {
  let done = false
  const finish = result => {
    if (done) return
    done = true
    clearTimeout(timer)
    resolve(result)
  }
  const fail = () => finish({ error: 'captcha' })
  const cancel = () => finish({ error: 'cancelled' })
  const timer = setTimeout(() => finish({ error: 'timeout' }), 180000)
  window.addEventListener('coda:dismiss', cancel, { once: true })
  const meta = document.createElement('meta')
  meta.name = 'viewport'
  meta.content = 'width=device-width,initial-scale=1'
  document.head.append(meta)
  document.documentElement.lang = 'zh-CN'
  document.body.innerHTML = search
    ? '<main><h1>搜索验证</h1><p>哔哩哔哩要求先完成人机验证。验证通过后可以继续搜索。</p>' +
      '<button disabled>正在加载安全验证…</button></main>'
    : '<main><h1>短信登录</h1><p>完成安全验证后，哔哩哔哩会向你填写的手机号发送验证码。</p>' +
    '<button disabled>正在加载安全验证…</button><small>未注册的手机号登录成功后，哔哩哔哩会自动创建账号。</small></main>'
  const style = document.createElement('style')
  style.textContent = ':root{color-scheme:light dark;font:16px/1.55 system-ui,sans-serif}' +
    'body{margin:0}main{max-width:340px;margin:auto;padding:clamp(32px,14vh,120px) 24px 24px}' +
    'h1{font-size:23px;margin:0}p,small{opacity:.78}button{color:white;background:#c62c60;' +
    'width:100%;padding:12px;font:inherit;font-weight:600;border-radius:14px;border:0;margin:8px 0 16px}' +
    'button:disabled{opacity:.6}button:enabled{cursor:pointer}'
  document.head.append(style)
  const button = document.querySelector('button')
  const script = document.createElement('script')
  script.src = v4 ? 'https://static.geetest.com/v4/gt4.js' : 'https://static.geetest.com/static/tools/gt.js'
  script.onerror = fail
  script.onload = () => {
    const init = v4 ? window.initGeetest4 : window.initGeetest
    const config = v4 ? { captchaId: gt, language: 'zho' }
      : { gt, challenge, offline: false, new_captcha: true, lang: 'zh-cn' }
    try {
      init({ ...config, https: true, product: 'bind', onError: fail }, instance => {
        instance.onError(fail)
        instance.onClose(cancel)
        instance.onSuccess(() => {
          const answer = instance.getValidate()
          if (!answer) return fail()
          finish(v4 ? { lot_number: answer.lot_number, captcha_output: answer.captcha_output,
            pass_token: answer.pass_token, gen_time: answer.gen_time }
            : { challenge: answer.geetest_challenge, validate: answer.geetest_validate, seccode: answer.geetest_seccode })
        })
        instance.onReady(() => {
          button.textContent = search ? '开始验证' : '验证并发送短信'
          button.disabled = false
          button.onclick = () => {
            button.disabled = true
            try { v4 ? instance.showCaptcha() : instance.verify() } catch { fail() }
          }
        })
      })
    } catch { fail() }
  }
  document.head.append(script)
})
`

export async function verify(client: Client, challengeData: Row | (() => Promise<Row>), track: (page: WebPage) => void) {
  client.check()
  // Use a script-free document on the official origin, with a fresh cookie jar.
  const page = await client.coda.ui.openPage({
    url: 'https://passport.bilibili.com/robots.txt',
    fetchHosts: ['api.geetest.com', 'gcaptcha4.geetest.com', 'gcaptcha4.geevisit.com']
  })
  try {
    client.check()
    track(page)
    await page.show({ title: '哔哩哔哩安全验证' })
    client.check()
    // Some hosts restrict show() to sign-in. Do not consume a search
    // challenge until the host has actually presented the verification UI.
    const search = typeof challengeData === 'function'
    const data = search ? await challengeData() : challengeData
    client.check()
    const v4 = data.type === 'geetest4'
    const { gt, challenge } = data.geetest || {}
    if ((!v4 && data.type !== 'geetest') || typeof gt !== 'string' || !gt || typeof data.token !== 'string' ||
      !data.token || (!v4 && (typeof challenge !== 'string' || !challenge)))
      client.fail('verification-required', '当前安全验证方式需要使用网页登录')
    const proof = await page.evaluate(widget, { gt, challenge: challenge || '', v4, search })
    client.check()
    if (proof?.error === 'cancelled') client.fail('cancelled', '已取消安全验证')
    if (proof?.error === 'timeout') client.fail('timeout', '验证超时，请重试')
    const fields = v4 ? ['lot_number', 'captcha_output', 'pass_token', 'gen_time'] : ['challenge', 'validate', 'seccode']
    const form: Record<string, string> = { token: data.token }
    for (const field of fields) {
      const value = field === 'gen_time' && Number.isSafeInteger(proof?.[field]) ? String(proof[field]) : proof?.[field]
      if (typeof value !== 'string' || !value || value.length > 8192)
        client.fail('verification-required', '安全验证未完成，请重试或使用网页登录')
      form[field] = value
    }
    return form
  } catch (e) {
    client.check()
    if (code(e) === 'page-lost' || code(e) === 'page-script')
      client.fail('verification-required', '验证页面已失效，请重试')
    throw e
  } finally { await page.close().catch(() => {}) }
}
