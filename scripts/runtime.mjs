import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import vm from 'node:vm'
import { unzipSync, strFromU8 } from 'fflate'

export const files = unzipSync(readFileSync('dist/bilibili.codaplugin'))
export const manifest = JSON.parse(strFromU8(files['plugin.json']))
export function load(network, platform = 'android', ui = {}) {
  const context = { module: { exports: {} }, setTimeout, clearTimeout, URLSearchParams }
  vm.runInNewContext(strFromU8(files[manifest.main]), context, { timeout: 1500 })
  let source
  const close = context.module.exports.activate({
    device: { platform }, net: { fetch: network }, ui,
    codec: { base64: { encode: bytes => Buffer.from(bytes).toString('base64') },
      utf8: { decode: bytes => Buffer.from(bytes).toString('utf8') } },
    crypto: { md5: bytes => createHash('md5').update(bytes).digest('hex'),
      sha256: bytes => createHash('sha256').update(bytes).digest('hex') },
    sources: { register(s) { source = s }, error(code, message, details) { return Object.assign(new Error(message), { code, details }) } }
  })
  return { source, close, cap: name => source.capabilities[name + '@1'] }
}
export async function network(url, options) {
  const host = new URL(url).hostname
  if (!manifest.hosts.some(h => host === h || h.startsWith('*.') && host.endsWith(h.slice(1)))) throw Error('host')
  const response = await fetch(url, {
    method: options.method, headers: { 'User-Agent': options.userAgent, ...options.headers },
    body: options.form ? new URLSearchParams(options.form) : options.body, redirect: options.redirect,
    signal: AbortSignal.timeout(options.timeout)
  })
  return response
}
