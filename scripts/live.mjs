// Guest only. Real requests go through the bundled plugin. No signed URLs,
// credentials, responses, or media files are printed or written to disk.
import { spawn, spawnSync } from 'node:child_process'
import assert from 'node:assert/strict'
import * as http from 'node:http'
import * as tls from 'node:tls'
import { load, network } from './runtime.mjs'

if (process.env.HTTPS_PROXY) {
  http.setGlobalProxyFromEnv?.()
  if (tls.getCACertificates && tls.setDefaultCACertificates) {
    tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])
  }
}
const base = process.env.BILI_TEST_BV || 'BV1q4FTeBEMj'
const calls = new Map()
const app = load(async (url, init) => {
  const path = new URL(url).pathname
  calls.set(path, (calls.get(path) || 0) + 1)
  if (init.method === 'POST' || init.headers?.Cookie?.includes('SESSDATA')) throw Error('Guest checks only')
  return network(url, init)
})
const cap = app.cap
async function check(name, fn) {
  try { console.log('PASS', name, await fn() || '') }
  catch (e) {
    process.exitCode = 1
    console.error('FAIL', name, e.code || e.name, e.details?.status ?? '')
  }
}
function decode(bytes) {
  return new Promise((resolve, reject) => {
    const player = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-i', 'pipe:0',
      '-map', '0:a:0', '-f', 's16le', '-ac', '1', '-ar', '16000', 'pipe:1'], { timeout: 60000 })
    let count = 0, peak = 0
    player.stdout.on('data', buf => {
      count += buf.length
      for (let i = 0; i + 1 < buf.length; i += 2) peak = Math.max(peak, Math.abs(buf.readInt16LE(i)))
    })
    player.stderr.resume()
    player.stdin.on('error', reject)
    player.on('error', reject)
    player.on('exit', status => {
      if (status || peak < 50 || !count) reject(Error('decode'))
      else resolve(Math.round(count / 32))
    })
    player.stdin.end(bytes)
  })
}
async function range(source, start, end, headers) {
  const res = await fetch(source.url, { headers: { ...headers, Range: 'bytes=' + start + '-' + end },
    redirect: 'error', signal: AbortSignal.timeout(30000) })
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-range'), 'bytes ' + start + '-' + end + '/' + source.size)
  const bytes = Buffer.from(await res.arrayBuffer())
  assert.equal(bytes.length, end - start + 1)
  return bytes
}
const native = { 'User-Agent': 'Coda Android' }
const web = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36',
  Referer: 'https://www.bilibili.com/', Origin: 'https://www.bilibili.com' }

await check('Apple AAC compatibility, complete guest recording', async () => {
  const host = load(network, 'ios')
  try {
    const { items: [song] } = await host.cap('search').searchSongs('BV1914y1r7uk?p=9', 1, 0)
    const times = []
    for (const tier of ['exhigh', 'higher', 'standard']) {
      const s = await host.cap('playback.audio').getAudioSource(song, tier)
      const prefix = 'data:audio/aac;base64,'
      assert.ok(s.url.startsWith(prefix))
      const audio = Buffer.from(s.url.slice(prefix.length), 'base64')
      assert.equal(audio.length, s.size)
      const ms = await decode(audio)
      assert.ok(ms > 189000 && Math.abs(ms - s.durationMs) < 500)
      times.push(ms)
    }
    return times
  } finally { host.close() }
})
let multi
await check('BV, AV, multi-P', async () => {
  const result = await cap('search').searchSongs(base, 200, 0)
  assert.ok(result.items.length >= 2)
  multi = result.items[1]
  if (base === 'BV1q4FTeBEMj') {
    assert.equal(multi.title, '晴天')
    assert.equal(multi.artists[0].name, '周杰伦')
  }
  const viaAv = (await cap('search').searchSongs('av' + multi.data.aid + '?p=2', 1, 0)).items[0]
  assert.equal(viaAv.id, multi.id)
  assert.notEqual(multi.id, result.items[0].id)
  return result.total + ' parts, ' + multi.id
})
if (multi) {
  const player = cap('playback.audio')
  await check('quality switch', async () => {
    const options = await player.qualityOptions(multi)
    assert.ok(options.length >= 2)
    const answers = []
    for (const opt of options) answers.push(await player.getAudioSource(multi, opt.quality))
    assert.equal(new Set(answers.map(a => a.size)).size, answers.length)
    return answers.map(a => a.title).join(' / ')
  })
  const get = () => player.getAudioSource(multi, 'exhigh')
  await check('CDN Referer, Origin, UA and nonzero Range', async () => {
    const source = await get()
    await range(source, 65536, 67583, web)
    return '206'
  })
  await check('native Android headers, full audio and seek', async () => {
    const s = await get()
    assert.ok(s.size < 50 * 1024 * 1024)
    const whole = await range(s, 0, s.size - 1, native)
    const duration = await decode(whole)
    assert.ok(Math.abs(duration - s.durationMs) < 2000)
    const first = whole.indexOf('moof') - 4
    const later = whole.indexOf('moof', Math.floor(whole.length / 2)) - 4
    assert.ok(first > 0 && later > first)
    const suffix = await range(s, later, s.size - 1, native)
    assert.ok(suffix.equals(whole.subarray(later)))
    const afterSeek = await decode(Buffer.concat([whole.subarray(0, first), suffix]))
    assert.ok(afterSeek > 2000 && afterSeek < duration)
    return JSON.stringify({ bytes: whole.length, duration, seekByte: later, afterSeek })
  })
  await check('stock iOS DASH, no Referer, open-ended seek', async () => {
    const host = load(network, 'ios')
    try {
      const s = await host.cap('playback.audio').getAudioSource(multi, 'exhigh')
      assert.equal(new URL(s.url).searchParams.get('platform'), 'iphone')
      assert.ok(s.size < 50 * 1024 * 1024 && !s.boundedRanges)
      const headers = { 'User-Agent': 'Coda/1 CFNetwork Darwin', 'Accept-Encoding': 'identity', 'Icy-MetaData': '1' }
      const start = await range(s, 0, 1, headers)
      const get = async (offset, status) => {
        const res = await network(s.url, { userAgent: headers['User-Agent'], redirect: 'error', timeout: 30000,
          headers: offset == null ? headers : { ...headers, Range: 'bytes=' + offset + '-' } })
        assert.equal(res.status, status)
        if (offset != null) assert.equal(res.headers.get('content-range'), 'bytes ' + offset + '-' + (s.size - 1) + '/' + s.size)
        return Buffer.from(await res.arrayBuffer())
      }
      const bytes = await get(null, 200)
      assert.ok(bytes.length === s.size && start.equals(bytes.subarray(0, 2)))
      const middle = Math.floor(s.size / 2)
      assert.ok((await get(middle, 206)).equals(bytes.subarray(middle)))
      const duration = await decode(bytes)
      assert.ok(Math.abs(duration - s.durationMs) < 2000)
      return { bytes: bytes.length, duration, seekByte: middle }
    } finally { host.close() }
  })
  await check('open-ended ranges and direct FFmpeg seek', async () => {
    const host = load(network, 'macos')
    try {
      const resolve = () => host.cap('playback.audio').getAudioSource(multi, 'exhigh')
      const s = await resolve()
      const second = Math.min(152, Math.floor(s.durationMs / 1500))
      const proxy = process.env.HTTPS_PROXY
      const cert = process.env.SSL_CERT_FILE
      const seek = url => spawnSync('ffmpeg', ['-nostdin', '-loglevel', 'debug', '-xerror',
        ...(proxy ? ['-http_proxy', proxy] : []), '-tls_verify', '1', ...(cert ? ['-ca_file', cert] : []),
        '-user_agent', 'Coda/1 CFNetwork Darwin', '-headers', 'Accept-Encoding: identity\r\nIcy-MetaData: 1\r\n',
        '-ss', String(second), '-i', url, '-t', '8', '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'
      ], { timeout: 45000, maxBuffer: 2000000 })
      // Match the native Apple request and the host's re-resolution on CDN refusal.
      let ff = seek(s.url)
      const retried = ff.status !== 0 && ff.stderr.toString().includes('HTTP error 403')
      if (retried) ff = seek((await resolve()).url)
      assert.equal(ff.status, 0)
      const ranges = ff.stderr.toString().match(/Range: bytes=[1-9]\d*-/g) || []
      assert.ok(ranges.length && ff.stdout.length >= 252800)
      return { second, retried, ranges: ranges.length, decodedBytes: ff.stdout.length }
    } finally { host.close() }
  })
}
if (!process.argv.includes('--audio-only')) {
  for (const keyword of ['夜曲', '全站:夜曲']) await check(keyword, async () => {
    calls.clear()
    const r = await cap('search').searchSongs(keyword, 20, 0)
    const count = () => Array.from(calls.values()).reduce((sum, n) => sum + n, 0)
    const first = count()
    const repeat = await cap('search').searchSongs('  ' + keyword + ' ', 3, 0)
    assert.equal(first, count())
    assert.equal(repeat.items[0].id, r.items[0].id)
    assert.ok(r.items.length && r.items.every(s => /^BV\w{10}:\d+$/.test(s.id)))
    return { songs: r.items.length, requests: first, detailed: calls.get('/x/web-interface/view') || 0 }
  })
  await check('short link', async () => {
    const page = await cap('search').searchSongs('https://b23.tv/BV1dkUMzxEgW', 1, 0)
    assert.ok(page.items[0].id.startsWith('BV1dkUMzxEgW:'))
  })
  await check('suggestions', async () => assert.ok((await cap('search').suggestions('夜曲', 5)).length))
  await check('music feed, charts and featured covers', async () => {
    const r = await cap('coda.home').getHomeFeed()
    assert.ok(r.music.length && r.hot.length)
    const cards = await cap('recommendations').getRecommendedCollections(3)
    assert.deepEqual(cards, r.collections)
    assert.equal(new Set(cards.map(p => p.coverUrl)).size, 3)
    for (const card of cards) {
      const detail = await cap('catalog').getPlaylistDetail(card)
      assert.equal(card.trackCount, detail.songs.length)
      assert.equal(card.trackCount, detail.playlist.trackCount)
      const url = new URL(card.coverUrl)
      url.searchParams.set('param', '512y512') // Swift host's resizedImageURL
      const res = await network(url.href, { userAgent: 'Coda', redirect: 'error', timeout: 15000 })
      assert.equal(res.status, 200)
      assert.match(res.headers.get('content-type'), /^image\//i)
      assert.ok((await res.arrayBuffer()).byteLength > 512)
    }
    return cards.map(p => p.trackCount).join('/')
  })
  await check('season, related, comments, lyrics', async () => {
    const song = (await cap('search').searchSongs('BV1Z9gT61EnM', 1, 0)).items[0]
    const group = await cap('catalog').getAlbumDetail(song.album)
    assert.ok(group.songs.length > 1)
    assert.equal(group.album.trackCount, group.songs.length)
    const related = await cap('catalog').getSimilarSongs(song, 3)
    assert.ok(related.length)
    const comments = await cap('coda.comments').getComments(song, 'hot', 0, 5)
    assert.ok(comments.comments.length)
    const lyrics = await cap('lyrics').getLyrics(song)
    return [group.songs.length, related.length, comments.comments.length, lyrics.lrc ? 'lyrics' : 'no lyrics'].join('/')
  })
  await check('public favorites', async () => {
    calls.clear()
    const list = await cap('search').searchPlaylists('fid:44233921', 1, 0)
    const cover = await cap('catalog').getPlaylistCover({ id: 'fav:44233921', title: '' })
    assert.ok(cover && cover === list.items[0].coverUrl)
    const url = new URL(cover)
    url.searchParams.set('param', '384y384')
    const res = await network(url.href, { userAgent: 'Coda', redirect: 'error', timeout: 15000 })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type'), /^image\//i)
    assert.ok((await res.arrayBuffer()).byteLength > 512)
    const before = [...calls.values()].reduce((a, b) => a + b, 0)
    const detail = await cap('catalog').getPlaylistDetail(list.items[0])
    assert.equal(before, [...calls.values()].reduce((a, b) => a + b, 0))
    assert.equal(list.items[0].trackCount, detail.songs.length)
    assert.equal(detail.playlist.trackCount, detail.songs.length)
    assert.equal(new Set(detail.songs.map(song => song.id)).size, detail.songs.length)
    assert.equal(detail.playlist.coverUrl, cover)
    assert.ok(detail.songs.length && !detail.isOwned)
    return { card: list.items[0].trackCount, songs: detail.songs.length, requests: before }
  })
  await check('QR and first poll', async () => {
    const auth = cap('auth'), { key } = await auth.createQr()
    const result = await auth.checkLogin(key)
    assert.equal(result.status, 'waiting')
    await auth.cancelQr(key)
    return result.status
  })
}
app.close()
