// Check the packaged entry against the actual JS preloads. No network or
// native media calls here. npm run live covers the CDN and decoder separately.
import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { strFromU8 } from 'fflate'
import { manifest, files } from './runtime.mjs'
import assert from 'node:assert/strict'

function bridge(setup) {
  const quick = ['android', 'windows'].includes(setup.device.platform)
  let dispatch, registered
  const send = (op, ...args) => quick ? dispatch('test', op, JSON.stringify(args))
    : globalThis['__coda_' + op + '__'](...args)
  function settle(id, ok, json) {
    if (!ok) throw Error(JSON.stringify(json))
    if (id === 1) {
      if (Object.keys(registered).length !== setup.sources.bilibili.requires.length) throw Error('registration')
      const auth = registered['auth@1'].members
      if (!['sendSmsCode', 'smsLogin', 'cancelLogin', 'webLogin', 'createQr'].every(m => auth.includes(m))) throw Error('login')
      const args = [{ id: 'no-cid' }, 'standard']
      send('invoke', 2, 'bilibili', 'playback.audio@1', 'getAudioSource', quick ? args : JSON.stringify(args))
    }
  }
  function result(id, ok, json) {
    if (id === 2 && !ok && json.code === 'not-found') { print('PASS ' + setup.device.platform); return }
    settle(id, ok, json)
  }
  function sync(name, args) {
    if (name === 'sources.register') registered = args[1].capabilities
    else if (name === 'settle') result(...args)
    else throw Error(name)
  }
  if (quick) globalThis.__coda_host__ = {
    call(_, name, json) { return JSON.stringify({ value: sync(name, JSON.parse(json)) }) }
  }
  else globalThis.__coda_native__ = { setup, sync, settle: result }
  globalThis.start = () => {
    if (quick) dispatch = globalThis.__coda_setup__('test', setup)
    globalThis.verify = () => send('activate', 1)
  }
}

const swift = readFileSync(process.env.CODA_ROOT + '/Sources/Coda/Core/Plugins/PluginHostPreload.swift', 'utf8')
const apple = swift.split('#"""')[1].split('"""#')[0]
const android = readFileSync(process.env.CODA_ANDROID_ROOT + '/app/src/main/assets/coda-host.js', 'utf8')
const windows = readFileSync(process.env.CODA_WINDOWS_ROOT + '/src/main/resources/plugins/coda-host.js', 'utf8')
for (const [platform, preload, engine] of [['android', android, 'qjs'], ['windows', windows, 'qjs'],
  ['ios', apple, 'jsc'], ['macos', apple, 'jsc']]) {
  const setup = { hostVersion: '0.1.7', pluginID: manifest.id, pluginVersion: manifest.version,
    sources: { bilibili: manifest.sources[0] }, device: { platform }, language: 'zh-Hans' }
  const path = 'dist/engine-' + platform + '.js'
  try {
    writeFileSync(path, ['(' + bridge + ')(' + JSON.stringify(setup) + ')', preload, 'start()',
      '(function(){\n' + strFromU8(files[manifest.main]) + '\n})()', 'verify()'].join('\n;\n'))
    const result = execFileSync(process.env[engine.toUpperCase()] || engine, [path], { encoding: 'utf8', timeout: 8000 })
    assert.match(result, /PASS/)
    console.log(result.trim())
  } finally { rmSync(path, { force: true }) }
}
