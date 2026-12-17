import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { load, manifest, files } from '../scripts/runtime.mjs'

const bvid = 'BV1q4FTeBEMj'
const song = { id: bvid + ':42', title: '曲名', durationMs: 100000, artists: '艺人' }
const nav = { wbi_img: { img_url: 'https://i.test/7cd084941338484aae1ad9425b84077c.png',
  sub_url: 'https://i.test/4932caff0ff746eab6f01bf08b70ac45.png' } }
const ok = (data, code = 0) => Response.json({ code, data })
const video = { bvid, aid: 123, cid: 42, title: '曲名', owner: { name: '投稿人', mid: 3 },
  pages: [{ page: 1, part: '曲名', cid: 42, duration: 100 }] }
const logged = { SESSDATA: 'test%2Cvalue', bili_jct: 'a'.repeat(32), DedeUserID: '24', userid: '24' }

test('the ZIP activates synchronously and declares the exact capability set', () => {
  const app = load(() => assert.fail(), 'ios', { openWebSession() {} })
  assert.deepEqual(Object.keys(app.source.capabilities).sort(), [...manifest.sources[0].requires].sort())
  assert.equal(app.source.id, manifest.id)
  assert.equal(JSON.parse(readFileSync('dist/index.json')).plugins[0].sha256,
    createHash('sha256').update(readFileSync('dist/bilibili.codaplugin')).digest('hex'))
  assert.equal(typeof app.cap('auth').webLogin, 'function')
  app.close()
})

test('the packaged mark is tintable and matches the release artwork', () => {
  const mark = manifest.sources[0].mark
  assert.equal(mark.image, undefined)
  assert.equal(files['assets/icon.png'], undefined)
  const svg = readFileSync('assets/icon.svg', 'utf8')
  const path = svg.match(/<path fill="(#[A-F0-9]+)" d="([^"]+)"/)
  assert.equal(mark.palette[0], path[1])
  const glyph = path[2].split(/ (?=[MLCZ])/).map(segment => {
    const op = segment[0]
    const points = segment.length === 1 ? [] : segment.slice(1).split(' ')
    assert.equal(points.length, { M: 2, L: 2, C: 6, Z: 0 }[op])
    assert.ok(points.every(n => Number(n) >= 0 && Number(n) <= 24))
    return [...points, op === 'Z' ? 'h' : op.toLowerCase()].join(' ')
  })
  assert.equal(mark.glyph, glyph.join(' '))
})

test('stable multi-P identity, version tags and credential-free short links', async () => {
  let reads = 0
  const app = load(async (url, o) => {
    if (url.includes('/spi')) return ok({})
    if (url.includes('b23.tv')) {
      assert.equal(o.redirect, 'manual')
      assert.ok(!o.cookies && !o.headers.Cookie)
      return Response.redirect('https://www.bilibili.com/video/' + bvid + '?p=2')
    }
    reads++
    return ok({ ...video, videos: 2, pages: [...video.pages, { cid: 43, page: 2, part: '曲名（翻唱·现场）', duration: 90 }] })
  })
  await app.cap('auth').restoreSession(logged)
  const search = key => app.cap('search').searchSongs(key, 5, 0)
  const [all, p] = await Promise.all([search(bvid), search('https://b23.tv/abc123')])
  assert.equal(reads, 1)
  assert.equal(all.items[1].id, p.items[0].id)
  assert.equal(p.items[0].durationMs, 90000)
  assert.deepEqual([...p.items[0].data.versions], ['翻唱', '现场'])
  assert.equal(p.items[0].data.singer, '')
  assert.equal(p.items[0].artists.length, 0)
  assert.equal(p.items[0].data.uploader, '投稿人')
  await assert.rejects(search(bvid + '?p=9'), { code: 'not-found' })
  app.close()
})

test('WBI, coalescing, expiry, permission boundaries and rejection of mixed streams', async () => {
  let resolutions = 0, probes = 0
  const app = load(async (url, opts) => {
    if (url.includes('/nav')) return ok(nav)
    if (url.includes('/playurl')) {
      const [unsigned, signature] = new URL(url).search.slice(1).split('&w_rid=')
      assert.equal(createHash('md5').update(unsigned + 'ea1db124af3c7062474693fa704f4ff8').digest('hex'), signature)
      const expired = ++resolutions === 1 ? '?deadline=1' : ''
      return ok({ timelength: 100000, dash: { audio: [{ mimeType: 'audio/mp4', codecs: 'mp4a.40.2',
        bandwidth: 160000, baseUrl: 'https://a.bilivideo.com/file' + expired,
        backupUrl: ['https://a.bilivideo.com.evil.org/file', 'https://b.bilivideo.com/file' + expired] }] } })
    }
    probes++
    assert.ok(!opts.cookies && !opts.headers.Cookie && !opts.headers.Authorization)
    assert.equal(opts.headers.Range, 'bytes=0-4095')
    assert.match(url, /^https:\/\/[ab]\.bilivideo\.com\/file$/)
    const buf = Buffer.alloc(4096)
    buf.write('ftyp.....moov....soun....mp4a' + (url.includes('//a.') ? 'vide' : ''), 4)
    return new Response(buf, { status: 206, headers: { 'Content-Range': 'bytes 0-4095/2000000' } })
  })
  await app.cap('auth').restoreSession(logged)
  const player = app.cap('playback.audio')
  const [result, other] = await Promise.all([player.getAudioSource(song, 'lossless'), player.getAudioSource(song, 'lossless')])
  assert.equal(result.url, 'https://b.bilivideo.com/file')
  assert.equal(other.quality, 'higher')
  assert.equal(resolutions, 2)
  assert.equal(probes, 2)
  await assert.rejects(player.getAudioSource({ ...song, source: 'qq' }, 'higher'), { code: 'not-found' })
  app.close()
})

test('iOS checks identical DASH media, falls back on denied open ranges and keeps web credentials private', async () => {
  const webURL = 'https://a.bilivideo.com/audio.m4s?web'
  const backup = 'https://b.bilivideo.com/audio.m4s?mobile'
  // PlayViewUniteReply.vod_info: duration=100000, one 2000000-byte AAC representation.
  const field = (tag, bytes) => [tag * 8 + 2, bytes.length, ...bytes]
  const reply = path => {
    const track = [8, 1, ...field(2, Buffer.from(backup.replace('//b.', '//a.'))),
      ...field(3, Buffer.from(path)), 56, 128, 137, 122]
    const body = field(1, [24, 160, 141, 6, ...field(6, track)])
    return Buffer.from([0, 0, 0, 0, body.length, ...body])
  }
  for (const [payload, expected] of [[reply(backup), backup], [reply(backup.replace('audio', 'other')), webURL],
    [reply(backup).subarray(0, 11), webURL]]) {
    let requests = 0
    const probes = []
    const app = load(async (address, options) => {
      const url = new URL(address)
      if (url.pathname.endsWith('/nav')) return ok(nav)
      if (url.pathname.endsWith('/playurl')) return ok({ timelength: 100000, dash: { audio: [{
        id: 1, baseUrl: webURL, bandwidth: 160000, mimeType: 'audio/mp4', codecs: 'mp4a.40.2'
      }] } })
      assert.equal(options.cookies, false)
      assert.ok(!options.headers.Cookie && !options.headers.Authorization && !options.headers.Referer)
      if (url.hostname === 'grpc.biliapi.net') {
        requests++
        assert.equal(options.method, 'POST')
        assert.equal(options.body.length, Buffer.from(options.body).readUInt32BE(1) + 5)
        return new Response(payload, { headers: { 'Content-Type': 'application/grpc' } })
      }
      probes.push(url.pathname)
      if (options.headers.Range === 'bytes=0-4095') {
        const buf = Buffer.alloc(4096)
        buf.write('ftyp.....moov....soun....mp4a', 4)
        return new Response(buf, { status: 206, headers: { 'Content-Range': 'bytes 0-4095/2000000' } })
      }
      assert.equal(options.headers.Range, 'bytes=1998976-')
      if (address !== expected) return new Response('', { status: 403 })
      return new Response(Buffer.alloc(1024), { status: 206, headers: { 'Content-Range': 'bytes 1998976-1999999/2000000' } })
    }, 'ios')
    try {
      await app.cap('auth').restoreSession(logged)
      const resolve = tier => app.cap('playback.audio').getAudioSource({ ...song, data: { aid: 123 } }, tier)
      const [a, b] = await Promise.all([resolve('higher'), resolve('exhigh')])
      assert.equal(a.url, expected)
      assert.equal(b.url, expected)
      assert.ok(!a.boundedRanges && probes.every(p => p === '/audio.m4s'))
      assert.equal(requests, 1)
    } finally { app.close() }
  }
})

test('authentication, CSRF, no replay of failed writes and cancellation on logout', async () => {
  let writes = 0, finish
  const app = load(async (url, opts) => {
    if (url.includes('folder/add')) {
      assert.equal(opts.form.csrf, logged.bili_jct)
      assert.equal(opts.form.privacy, '1')
      assert.ok(opts.headers.Cookie.includes('SESSDATA=test%2Cvalue'))
      writes++
      return new Response('', { status: 503 })
    }
    return new Promise(resolve => { finish = resolve })
  })
  const login = app.cap('auth')
  await assert.rejects(app.cap('library').getUserPlaylists(), { code: 'auth-required' })
  await login.restoreSession(logged)
  await assert.rejects(app.cap('mutations').createPlaylist('test', true), { code: 'network' })
  assert.equal(writes, 1)
  const pending = app.cap('search').searchSongs(bvid, 10, 0)
  while (!finish) await new Promise(resolve => setTimeout(resolve, 10))
  await login.logout()
  finish(ok(video))
  await assert.rejects(pending, { code: 'cancelled' })
  app.close()
})

test('search challenge stops requests and offers one user-initiated official session', async () => {
  let calls = 0, opened = 0
  const notices = []
  const app = load(async (url, o) => {
    if (url.includes('/spi')) return ok({ b_3: 'device' })
    calls++
    assert.equal(new URL(url).searchParams.get('keyword'), '夜 曲')
    assert.equal(new URL(url).searchParams.has('tids'), false)
    if (calls === 1) return ok({ v_voucher: 'challenge' })
    assert.equal(o.headers.Cookie, 'buvid3=device; x-bili-gaia-vtoken=approved')
    return ok({ result: [{ ...video, duration: 100, videos: 1 }] })
  }, 'ios', { toast(s) { notices.push(s) }, async openWebSession(options) {
    opened++
    assert.equal(options.url, 'https://search.bilibili.com/all?keyword=' + encodeURIComponent('夜 曲'))
    assert.equal(options.cookies[0].name, 'buvid3')
    if (opened === 1) throw Object.assign(Error(), { code: 'cancelled' })
    return { url: options.url, cookies: [
      { name: 'SESSDATA', value: 'unknown', domain: '.bilibili.com' },
      { name: options.finish.cookie, value: 'bad', domain: 'other.invalid' },
      { name: options.finish.cookie, value: 'approved', domain: '.bilibili.com' }
    ] }
  } })
  const search = app.cap('search')
  for (const term of [' 全站:夜   曲 ', 'b']) await assert.rejects(search.searchSongs(term, 1, 0), { code: 'verification-required' })
  assert.equal(notices.length, 1)
  assert.match(notices[0], /人机验证.*B站验证/)
  const [command] = await search.suggestions('b', 5)
  assert.equal(command, 'B站验证')
  assert.equal(opened, 0)
  await assert.rejects(search.searchSongs(command, 1, 0), { code: 'cancelled' })
  assert.equal(calls, 1)
  const result = await search.searchSongs(command, 1, 0)
  assert.equal(result.items[0].id, song.id)
  assert.equal(calls, 2)
  app.close()
})

test('only the server can accept a search proof, and it stays with the challenged session', async () => {
  let attempts = 0, reads = 0, windows = 0
  const app = load(async (url, o) => {
    if (url.includes('/gaia-vgate/')) {
      assert.equal(o.method, 'POST')
      assert.equal(o.form.csrf, logged.bili_jct)
      if (url.endsWith('/register')) {
        assert.equal(o.form.v_voucher, 'voucher')
        return ok(challenge)
      }
      assert.equal(o.form.token, challenge.token)
      assert.equal(o.form.validate, proof.validate)
      return ok({ is_valid: ++attempts === 1 ? 0 : 1 })
    }
    if (url.includes('/view')) {
      assert.doesNotMatch(o.headers.Cookie, /gaia|voucher/)
      return ok(video)
    }
    reads++
    if (reads === 1) return ok({ v_voucher: 'voucher' }, -352)
    assert.match(o.headers.Cookie, /x-bili-gaia-vtoken=ticket$/)
    return ok({ result: [{ ...video, duration: 100 }] })
  }, 'ios', { async openPage() {
    windows++
    return { async show() {}, async close() {}, async evaluate(_, args) {
      assert.equal(args.search, true)
      assert.deepEqual(Object.keys(args).sort(), ['challenge', 'gt', 'search', 'v4'])
      return proof
    } }
  } })
  await app.cap('auth').restoreSession(logged)
  const run = term => app.cap('search').searchSongs(term, 1, 0)
  await assert.rejects(run('歌'), { code: 'verification-required' })
  await assert.rejects(run('B站验证'), /未通过/)
  assert.equal(reads, 1)
  await Promise.all([run('B站验证'), run('B站验证')])
  assert.deepEqual([reads, attempts, windows], [2, 2, 2])
  await run(bvid)
  await app.cap('auth').logout()
  await assert.rejects(run('B站验证'), /没有待处理/)
  app.close()
})

test('rate limits are distinct from verification and honor Retry-After', async () => {
  let requests = 0
  const app = load(async url => {
    if (url.includes('/spi')) return ok({ b_3: 'device' })
    requests++
    return new Response('', { status: 429, headers: { 'Retry-After': '90' } })
  })
  for (const term of ['a', 'b']) await assert.rejects(app.cap('search').searchSongs(term, 1, 0),
    { code: 'rate-limited', message: /频繁.*秒/ })
  assert.equal(requests, 1)
  app.close()
})

test('search tabs share AV cards, preserve order and clean recording credits', async () => {
  const titles = ['【4K修复】周杰伦 - 夜曲 MV 2160P修复版 新专辑《最伟大的作品》即将发行',
    '《夜曲》周杰伦丨百万级录音棚试听丨【Hi-Res无损】', '【4K Hi-Res】夜曲-周杰伦',
    '【现场】周杰伦《夜曲》', '大力【翻唱】《夜曲》', '【洛天依原创】《兔子先生》【2026官方重置版】',
    '【纯享】《夜曲》+《晴天》串烧', '周杰伦《夜曲》加速版', '周杰伦《夜曲》Remix']
  const rows = titles.map((title, i) => ({ title, aid: i + 20, bvid: 'BV' + String(i).padStart(10, '0') }))
  let searches = 0, batches = 0
  const app = load(async url => {
    if (url.includes('/spi')) return ok({ b_3: 'device' })
    if (url.includes('search/type')) {
      searches++
      return ok({ result: rows, numResults: 50 })
    }
    assert.ok(url.includes('article/cards'))
    batches++
    return ok(Object.fromEntries(rows.map((r, i) => ['av' + r.aid, { ...r, cid: 55 + i, videos: 1,
      duration: 230, owner: video.owner, desc: i === 4 ? '原唱：周杰伦\n翻唱：大力滴滴滴' : '' }]).reverse()))
  })
  const api = app.cap('search')
  const [page, , , suggestions] = await Promise.all([api.searchSongs('夜曲', 20, 0), api.searchAlbums('音乐: 夜曲', 3, 0),
    api.searchPlaylists(' 夜曲 ', 5, 0), api.suggestions(bvid, 3)])
  assert.equal(suggestions.length, 0)
  assert.equal(searches, 1)
  assert.equal(batches, 1)
  const items = page.items
  assert.equal(items.length, rows.length)
  for (const s of items.slice(0, 3)) {
    assert.equal(s.title, '夜曲')
    assert.equal(s.artists[0].name, '周杰伦')
    assert.equal(s.data.uploader, '投稿人')
  }
  assert.equal(items[0].data.videoTitle, titles[0])
  assert.equal(items[3].title, '夜曲（现场）')
  assert.equal(items[4].title, '夜曲（翻唱）')
  assert.equal(items[4].artists[0].name, '大力滴滴滴')
  assert.equal(items[5].artists[0].name, '洛天依')
  assert.ok(items[6].data.anthology && !items[6].data.singer)
  assert.equal(items[7].title, '夜曲（加速版）')
  assert.equal(items[8].title, '夜曲（Remix）')
  app.close()
})

test('library, search and detail count the same valid parts and keep the right covers', async () => {
  const cdn = 'https://i0.hdslb.com/bfs/'
  const reads = []
  const single = { type: 2, page: 1, bv_id: 'BV1WKg3z5Ehi', ugc: { first_cid: 5 }, cover: cdn + 'frame' }
  const multi = { type: 2, page: 3, bvid, ugc: { first_cid: 42 } }
  const expired = { type: 2, attr: 9, cover: cdn + 'expired' }
  let liked = true
  const app = load(async (url, opts) => {
    if (url.includes('/created/list-all')) return ok({ list: [1, 2, 3, 4].map(id => ({
      id, mid: 24, attr: id === 1 ? 0 : 2, title: String(id), media_count: id === 3 ? 0 : 2,
      cover: id === 4 ? cdn + 'custom' : ''
    })) })
    if (url.includes('/collected/list')) return ok({ list: [{ id: 5, mid: 30, media_count: 1 }] })
    if (url.includes('/created/list')) return ok({ list: [
      { id: 2, mid: 30, cover: cdn + 'wrong' }, { id: 1, mid: 24, cover: cdn + 'default' }
    ] })
    if (url.includes('/web-interface/view')) return ok({ ...video, pages: [42,43,44].map((cid, i) => ({ page: i+1, cid })) })
    if (url.includes('/resource/deal')) {
      assert.equal(opts.form.del_media_ids, '1')
      liked = false
      return ok({})
    }
    const id = Number(new URL(url).searchParams.get('media_id'))
    reads.push(id)
    const medias = { 1: liked ? [multi, single] : [single], 2: [expired, single], 4: [expired], 5: [multi] }[id]
    return ok({ info: { id, mid: id === 5 ? 30 : 24, attr: id === 1 ? 0 : 2 }, medias })
  })
  await app.cap('auth').restoreSession(logged)
  const library = app.cap('library'), catalog = app.cap('catalog')
  const folders = await library.getUserPlaylists()
  assert.deepEqual(Array.from(folders, p => p.coverUrl), ['default', 'frame', null, 'custom', null].map(s => s ? cdn + s : undefined))
  assert.deepEqual(Array.from(folders, p => p.trackCount), [4, 1, 0, 0, 3])
  assert.equal(folders[0].isLiked, true)
  assert.equal((await library.getLikedSongs()).length, 4)
  assert.equal(await catalog.getPlaylistCover({ id: 'fav:2' }), cdn + 'frame')
  const card = (await app.cap('search').searchPlaylists('fid:1', 1, 0)).items[0]
  const detail = await catalog.getPlaylistDetail(card)
  assert.equal(card.trackCount, detail.songs.length)
  assert.equal(detail.playlist.trackCount, 4)
  assert.deepEqual(reads.sort(), [1, 2, 4, 5])
  await app.cap('mutations').likeSong(detail.songs[1], false)
  assert.equal((await library.getUserPlaylists())[0].trackCount, 1)
  app.close()
})

test('favorite pagination drops partial batches and deduplicates BV + CID across pages', async () => {
  const a = { type: 2, bvid, page: 1, ugc: { first_cid: 1 } }
  const b = { ...a, bvid: 'BV1WKg3z5Ehi' }
  let pages = 0
  const app = load(async url => {
    if (url.includes('/spi')) return ok({})
    if (url.includes('/medialist/')) return ok({ has_more: true,
      media_list: [{ ...a, id: 100, pages: [{ id: 1, page: 1 }] }] })
    const first = new URL(url).searchParams.get('pn') === '1'
    pages++
    return ok({ info: { id: 8, media_count: 4 }, medias: first ? [a] : [a, b, { ...b, attr: 1 }], has_more: first })
  })
  const card = (await app.cap('search').searchPlaylists('fid:8', 1, 0)).items[0]
  const detail = await app.cap('catalog').getPlaylistDetail(card)
  assert.equal(card.trackCount, 2)
  assert.equal(detail.songs.length, 2)
  assert.equal(pages, 2)
  app.close()
})

test('a missing folder page does not hide other cards or turn a damaged folder into an empty one', async () => {
  const calls = []
  const app = load(async url => {
    const u = new URL(url)
    if (url.includes('created/list-all')) return ok({ list: [1, 2, 3].map(id =>
      ({ id, mid: 24, attr: id === 1 ? 0 : 2, title: '夹' + id, media_count: 2 })) })
    if (url.includes('collected/list')) return ok({ list: [] })
    if (url.includes('created/list')) return ok({ count: 3, list: null })
    if (url.includes('/medialist/')) {
      calls.push('bulk')
      assert.equal(u.searchParams.get('biz_id'), '1')
      // Two CIDs from just one video cannot account for two saved resources.
      return ok({ has_more: false, media_list: [{ type: 2, bvid, page: 2, pages: [{ id: 1 }, { id: 2 }] }] })
    }
    const id = Number(u.searchParams.get('media_id'))
    calls.push(id)
    if (id === 1) return ok({ info: { id, media_count: 2 }, medias: null, has_more: false })
    if (id === 2) return ok({ info: { id }, medias: [{ type: 2, bvid, page: 1, cid: 42 }] })
    return ok({ info: { id } })
  }, 'ios')
  try {
    await app.cap('auth').restoreSession(logged)
    const lib = app.cap('library'), catalog = app.cap('catalog')
    const cards = await lib.getUserPlaylists()
    assert.deepEqual(Array.from(cards, p => p.title), ['夹1', '夹2', '夹3'])
    assert.deepEqual(Array.from(cards, p => p.trackCount), [undefined, 1, undefined])
    assert.equal((await catalog.getPlaylistDetail(cards[1])).songs[0].id, song.id)
    for (const read of [() => lib.getLikedSongs(), () => catalog.getPlaylistDetail(cards[2])])
      await assert.rejects(read(), e => e.code === 'invalid-response' && e.details.stage === 'contents' &&
        e.details.httpStatus === 200 && e.details.biliCode === 0 && !/登录|验证/.test(e.message))
    assert.deepEqual(calls.sort(), [1, 2, 3, 'bulk'])
  } finally { app.close() }
})

test('an incomplete refresh retains only the current session’s card, never stale membership', async () => {
  let missing = false
  const cover = 'https://i0.hdslb.com/bfs/cover'
  const app = load(async url => {
    if (url.includes('created/list-all')) return ok({ list: [{ id: 12, mid: 24, attr: 0 }] })
    if (url.includes('collected/list')) return ok({ list: [] })
    if (url.includes('folder/add')) { missing = true; return ok({ id: 15, mid: 24 }) }
    return ok({ info: { id: 12 }, medias: missing ? null : [{ type: 2, bvid, cid: 42, page: 1, cover }] })
  }, 'ios')
  try {
    const auth = app.cap('auth')
    await auth.restoreSession(logged)
    const lib = app.cap('library')
    assert.equal((await lib.getUserPlaylists())[0].trackCount, 1)
    await app.cap('mutations').createPlaylist('新建', true)
    const [card] = await lib.getUserPlaylists()
    assert.equal(card.coverUrl, cover)
    assert.equal(card.trackCount, 1)
    await assert.rejects(lib.getLikedSongs(), { code: 'invalid-response' })
    await auth.restoreSession(logged)
    const [fresh] = await app.cap('library').getUserPlaylists()
    assert.equal(fresh.coverUrl, undefined)
    assert.equal(fresh.trackCount, undefined)
  } finally { app.close() }
})

test('a confirmed empty folder needs no fallback, a missing first page can recover all parts via playback', async () => {
  let bulk = 0
  const app = load(async url => {
    const u = new URL(url)
    if (url.includes('/medialist/')) {
      bulk++
      assert.equal(u.searchParams.get('biz_id'), '3')
      if (u.searchParams.get('oid') === '12') return ok({ has_more: false, media_list: null })
      return ok({ has_more: true, media_list: [{ type: 2, id: 12, bvid, page: 2, pages: [{ id: 42 }, { id: 43 }] }] })
    }
    const id = Number(u.searchParams.get('media_id'))
    if (id === 1) return ok({ info: { id, media_count: '0' }, has_more: '0' })
    if (id === 2) return ok({ info: { id, media_count: 0 }, medias: null, has_more: false })
    return ok({ info: { id, media_count: 1 }, medias: [], has_more: false })
  }, 'ios')
  try {
    await app.cap('auth').restoreSession(logged)
    const catalog = app.cap('catalog')
    for (const id of ['fav:1', 'fav:2']) assert.equal((await catalog.getPlaylistDetail({ id })).songs.length, 0)
    assert.equal(bulk, 0)
    const card = (await app.cap('search').searchPlaylists('fid:3', 1, 0)).items[0]
    assert.equal(card.trackCount, 2)
    assert.deepEqual(Array.from((await catalog.getPlaylistDetail(card)).songs, t => t.id), [song.id, bvid + ':43'])
    assert.equal(bulk, 2)
  } finally { app.close() }
})

test('a missing continuation or a verification challenge cannot yield a partial playlist', async () => {
  for (const blocked of [false, true]) {
    let count = 0
    const app = load(async url => {
      count++
      if (url.includes('/medialist/')) return blocked ? ok({ need_verify: 1 }) : ok({ has_more: false, media_list: [] })
      if (url.includes('pn=2')) return ok({ info: { id: 1, media_count: 0 }, medias: null, has_more: false })
      return ok({ info: { id: 1, media_count: 22 }, has_more: true,
        medias: blocked ? null : [{ type: 2, bvid, cid: 42, page: 1 }] })
    }, 'ios')
    try {
      await app.cap('auth').restoreSession(logged)
      await assert.rejects(app.cap('catalog').getPlaylistDetail({ id: 'fav:1' }), {
        code: blocked ? 'verification-required' : 'invalid-response'
      })
      assert.equal(count, blocked ? 2 : 3)
    } finally { app.close() }
  }
})

test('LRC offsets and repeated lines keep only supplied times', async () => {
  const app = load(async url => url.includes('/spi') ? ok({}) : ok({ ...video,
    desc: '歌词\n[offset:100]\n[00:01.1][00:04.900]第一句\n[00:02.34]第二句\n[00:03.5]第三句' }))
  const result = await app.cap('lyrics').getLyrics(song)
  assert.equal(result.lrc, '[00:01.000]第一句\n[00:02.240]第二句\n[00:03.400]第三句\n[00:04.800]第一句')
  assert.equal(result.main, undefined)
  app.close()
})

test('ordinary subtitles are ignored and labelled lyric timing is preserved', async () => {
  for (const label of ['中文', '歌词']) {
    const app = load(async url => {
      if (url.includes('/spi')) return ok({ b_3: 'device' })
      if (url.includes('/nav')) return ok(nav, -101)
      if (url.includes('/view')) return ok(video)
      if (url.includes('/v2?')) return ok({ cid: 42, bvid, subtitle: { subtitles: [
        { lan_doc: label, subtitle_url: '//i0.hdslb.com/bfs/lyrics' }
      ] } })
      assert.equal(label, '歌词')
      return Response.json({ body: [1.001, 2.5, 4].map(from => ({ from, content: '词' })) })
    })
    const result = await app.cap('lyrics').getLyrics(song)
    assert.equal(result.lrc, label === '中文' ? undefined : '[00:01.001]词\n[00:02.500]词\n[00:04.000]词')
    assert.equal(result.main, undefined)
    app.close()
  }
})

test('web authorization requests both parent-domain session and CSRF cookies', async () => {
  assert.ok(manifest.hosts.includes('bilibili.com'))
  const app = load(async (url, opts) => {
    assert.ok(url.endsWith('/nav'))
    assert.ok(opts.headers.Cookie.includes('SESSDATA=') && opts.headers.Cookie.includes('bili_jct='))
    return ok({ isLogin: true, mid: 24, uname: 'user' })
  }, 'android', {
    async openWebSession({ finish, url, userAgent }) {
      assert.equal(url, 'https://passport.bilibili.com/h5-app/passport/login')
      assert.match(userAgent, /Mobile/)
      assert.deepEqual(Array.from(finish.cookie), ['SESSDATA', 'bili_jct', 'DedeUserID'])
      return { url: 'https://passport.bilibili.com', cookies: finish.cookie.map(name =>
        ({ name, domain: '.bilibili.com', value: logged[name] })) }
    }
  })
  const result = await app.cap('auth').webLogin()
  assert.equal(result.credentials.userid, '24')
  app.close()
})

test('featured covers follow their own feeds, refresh and avoid extra video lookups', async () => {
  let hits = 0
  const cdn = 'https://i0.hdslb.com/bfs/'
  const app = load(async url => {
    if (url.includes('/spi')) return ok({})
    if (url.includes('/all_period')) return ok({ list: { year: [{ ID: 1 }] } })
    if (url.includes('/music_list')) {
      hits++
      return ok({ list: [{ creation_bvid: bvid, creation_first_cid: 42, creation_cover: 'http://i0.hdslb.com/bfs/song',
        mv_bvid: bvid, mv_aid: 123, mv_cover: 'https://bad.example/mv' }, { mv_bvid: bvid, mv_aid: 123, mv_cover: '//i0.hdslb.com/bfs/mv' }] })
    }
    if (url.includes('/article/cards')) return ok({ av123: { ...video, videos: 1 } })
    assert.ok(url.includes('/feed/rcmd'))
    return ok({ archives: [{ ...video, videos: 1, cover: cdn + new URL(url).searchParams.get('display_id') }] })
  })
  const first = await app.cap('coda.home').getHomeFeed()
  const cards = await app.cap('recommendations').getRecommendedCollections(3)
  assert.deepEqual(first.collections, cards)
  assert.deepEqual(Array.from(cards, p => p.trackCount), [1, 1, 1])
  for (const card of cards) {
    const detail = await app.cap('catalog').getPlaylistDetail(card)
    assert.equal(card.trackCount, detail.songs.length)
  }
  assert.deepEqual(Array.from(cards, p => p.coverUrl), ['song', 'mv', '1'].map(s => cdn + s))
  assert.deepEqual((await app.cap('explore').getSectionItems('music', 0, 3)).items, cards)
  assert.deepEqual(await app.cap('coda.charts').getToplists(), cards.slice(0, 2))
  assert.equal((await app.cap('coda.home').getHomeFeed(true)).collections[2].coverUrl, cdn + '2')
  assert.equal((await app.cap('catalog').getPlaylistDetail({ id: 'chart:hot' })).playlist.coverUrl, cdn + 'song')
  assert.equal(hits, 1)
  app.close()
})

const phone = { countryCode: '86', phone: '13900000000' }
const challenge = { type: 'geetest', token: 'ticket', geetest: { gt: 'public', challenge: 'start' } }
const proof = { challenge: 'checked', validate: 'answer', seccode: 'confirmed' }

test('SMS binds one verification to the recipient, accepts a corrected code and confirms the account', async () => {
  let sends = 0, attempts = 0
  const app = load(async (url, opts) => {
    if (url.endsWith('/nav')) {
      assert.ok(opts.headers.Cookie.includes('SESSDATA=' + logged.SESSDATA))
      return ok({ isLogin: true, mid: 24, uname: 'user' })
    }
    assert.ok(url.startsWith('https://passport.bilibili.com/x/passport-login/'))
    assert.ok(!opts.cookies && !opts.headers.Cookie && opts.redirect === 'error')
    if (url.endsWith('/captcha?source=main_web')) return ok(challenge)
    assert.equal(opts.method, 'POST')
    assert.ok(!url.includes('?') && opts.form.cid === '86' && opts.form.tel === phone.phone)
    if (url.endsWith('/web/sms/send')) {
      sends++
      assert.equal(opts.form.token, challenge.token)
      assert.equal(opts.form.validate, proof.validate)
      return ok({ captcha_key: 'ticket2' })
    }
    assert.ok(url.endsWith('/web/login/sms'))
    assert.equal(opts.form.captcha_key, 'ticket2')
    attempts++
    if (opts.form.code !== '123456') return Response.json({ code: -400, message: '短信验证码错误' })
    const response = ok({ status: 0 })
    for (const [name, value] of Object.entries(logged)) response.headers.append('Set-Cookie', name + '=' + value + '; Secure')
    return response
  }, 'ios', {
    async openPage() {
      return { async show() {}, async close() {}, async evaluate(_, args) {
        assert.deepEqual(Object.keys(args).sort(), ['challenge', 'gt', 'search', 'v4'])
        return proof
      } }
    }
  })
  const auth = app.cap('auth')
  const submit = (fields = {}) => auth.smsLogin({ ...phone, code: '123456', ...fields })
  await assert.rejects(auth.sendSmsCode({ ...phone, phone: '1' }), { code: 'invalid-argument' })
  assert.equal((await auth.sendSmsCode(phone)).resendSeconds, 60)
  await assert.rejects(auth.sendSmsCode(phone), { code: 'rate-limited' })
  await assert.rejects(submit({ phone: '13800000000' }), { code: 'code-expired' })
  await assert.rejects(submit({ code: '000001' }), { code: 'invalid-code' })
  const result = await submit()
  assert.deepEqual({ ...result.credentials }, logged)
  await assert.rejects(submit(), { code: 'code-expired' })
  assert.equal(sends, 1)
  assert.equal(attempts, 2)
  app.close()
})

test('international SMS keeps the local number and binds verification to the chosen dialling code', async () => {
  const recipient = { countryCode: '852', phone: '51234567' }
  const calls = []
  const app = load(async (url, opts) => {
    if (url.includes('/captcha?')) return ok(challenge)
    calls.push([opts.form.cid, opts.form.tel])
    if (url.endsWith('/sms/send')) return ok({ captcha_key: 'ticket2' })
    return Response.json({ code: -400, message: '短信验证码错误' })
  }, 'android', { async openPage() {
    return { async show() {}, async close() {}, async evaluate() { return proof } }
  } })
  try {
    const auth = app.cap('auth')
    await auth.sendSmsCode(recipient)
    const input = { ...recipient, code: '123456' }
    await assert.rejects(auth.smsLogin({ ...input, countryCode: '853' }), /区号/)
    assert.equal(calls.length, 1)
    await assert.rejects(auth.smsLogin(input), { code: 'invalid-code' })
    assert.deepEqual(calls, [['852', '51234567'], ['852', '51234567']])
  } finally { app.close() }
})

test('cancelling a pending safety challenge prevents a late SMS send', async () => {
  let requests = 0
  const shown = Promise.withResolvers(), answer = Promise.withResolvers()
  const app = load(async () => { requests++; return ok(challenge) }, 'android', {
    async openPage() {
      return { async show() {}, async close() {}, evaluate() { shown.resolve(); return answer.promise } }
    }
  })
  const auth = app.cap('auth')
  const sending = auth.sendSmsCode(phone)
  await Promise.race([shown.promise, sending])
  await auth.cancelLogin()
  answer.resolve(proof)
  await assert.rejects(sending, { code: 'cancelled' })
  await assert.rejects(auth.smsLogin({ ...phone, code: '123456' }), { code: 'code-expired' })
  assert.equal(requests, 1)
  app.close()
})

function assertAndroidFailure(error, category) {
  const mapped = { 'risk-control': 'refused', 'csrf-failed': 'rejected' }[category]
  assert.equal(error.code, mapped || category)
  if (mapped) assert.equal(error.details.category, category)
}

test('favorite denials keep the original stage and both codes without replay, logout or leaked response fields', async () => {
  for (const [http, status, data, kind, text, wait, message] of [
    [200, -101, {}, 'auth-required', /登录状态已失效/],
    [401, null, {}, 'auth-required', /重新登录/],
    [200, -111, {}, 'csrf-failed', /请求校验/],
    [429, -509, {}, 'rate-limited', /频繁.*90 秒/, '90'],
    [412, -412, {}, 'rate-limited', /90 秒/, '90'],
    [412, -352, { v_voucher: 'private_ticket' }, 'verification-required', /未提供.*入口/],
    [200, 0, { v_voucher: 'private_ticket' }, 'verification-required', /人机验证/],
    [403, -105, { verify_url: 'https://passport.bilibili.com.evil.org/verify' }, 'verification-required', /未提供.*入口/],
    [200, -352, {}, 'verification-required', /未提供.*入口/, null, '请先完成验证'],
    [200, -412, {}, 'rate-limited', /频繁/, null, '请求过于频繁'],
    [200, -352, {}, 'risk-control', /未说明具体原因/],
    [200, -401, {}, 'risk-control', /访问受限/],
    [412, null, {}, 'risk-control', /访问受限/],
    [418, -412, {}, 'risk-control', /访问受限/]
  ]) {
    let attempts = 0
    const notices = []
    const app = load(async (url, options) => {
      assert.match(options.headers.Cookie, /SESSDATA=test%2Cvalue/)
      if (url.includes('/web-interface/view')) return ok(video)
      attempts++
      assert.ok(url.includes('/created/list-all'))
      const headers = wait ? { 'Retry-After': wait } : {}
      return status === null ? new Response('<html>private_ticket</html>', { status: http, headers })
        : Response.json({ code: status, data, message: (message || '') + 'private_ticket bili_jct=user' }, { status: http, headers })
    }, 'android', { toast(message) { notices.push(message) } })
    try {
      await app.cap('auth').restoreSession(logged)
      for (let i = 0; i < 2; i++) await assert.rejects(app.cap('library').getUserPlaylists(), e => {
        assertAndroidFailure(e, kind)
        assert.match(e.message, text)
        assert.equal(e.details.stage, 'created')
        assert.equal(e.details.httpStatus, http)
        assert.equal(e.details.biliCode, status ?? undefined)
        assert.doesNotMatch(e.message + JSON.stringify(e.details), /private_ticket|bili_jct|SESSDATA|https:|B站验证|up_mid/)
        return true
      })
      assert.equal(attempts, 1)
      assert.equal(notices.length, 1)
      assert.match(notices[0], text)
      assert.equal((await app.cap('search').searchSongs(bvid, 1, 0)).items[0].id, song.id)
    } finally { app.close() }
  }
})

test('favorite verification never takes over search, opens a browser, or offers an unavailable entry', async () => {
  for (const [platform, allow, expected] of [
    ['android', true, /宿主不支持/], ['ios', false, /宿主不支持/], ['ios', true, /手动完成.*无法同步/]
  ]) {
    let opened = 0
    const open = async () => { opened++ }
    const app = load(async url => {
      assert.ok(url.includes('/fav/resource/list'))
      return ok({ verify_url: 'https://passport.bilibili.com/verify?token=private_ticket' }, -352)
    }, platform, { openExternal: open, openPage: open, ...(allow ? { openWebSession: open } : {}) })
    try {
      await app.cap('auth').restoreSession(logged)
      await assert.rejects(app.cap('search').searchPlaylists('fid:123', 1, 0), e => {
        assert.equal(e.code, 'verification-required')
        assert.equal(e.details.stage, 'contents')
        assert.match(e.message, expected)
        assert.doesNotMatch(e.message, /B站验证|private_ticket|搜索|https:/)
        return true
      })
      await assert.rejects(app.cap('search').searchSongs('B站验证', 1, 0), /没有待处理/)
      assert.equal(opened, 0)
    } finally { app.close() }
  }
})

test('a favorite block stops cover enrichment, bulk fallback and secondary video lookups', async () => {
  for (const stage of ['covers', 'playback', 'video']) {
    let blocked = false
    const paths = []
    const app = load(async url => {
      paths.push(new URL(url).pathname)
      if (url.includes('created/list-all')) return ok({ list: [{ id: 12, mid: 24, media_count: 1 }] })
      if (url.includes('collected/list')) return ok({ list: [] })
      if (url.includes('resource/list') && url.includes('/fav/')) return ok({ info: { id: 12 }, has_more: stage === 'playback',
        medias: [{ type: 2, bvid, page: 2 }] })
      blocked = true
      return ok({ v_voucher: 'private_ticket' }, -352)
    })
    try {
      await app.cap('auth').restoreSession(logged)
      const call = stage === 'covers' ? app.cap('library').getUserPlaylists()
        : app.cap('catalog').getPlaylistDetail({ id: 'fav:12' })
      await assert.rejects(call, e => e.code === 'verification-required' && e.details.stage === stage)
      assert.ok(blocked)
      assert.equal(paths.length, stage === 'covers' ? 3 : 2)
    } finally { app.close() }
  }
})

test('failed favorites writes leave the last successful folder and login intact', async () => {
  let requests = 0
  const app = load(async (url, options) => {
    requests++
    if (url.includes('created/list-all')) return ok({ list: [{ id: 1, mid: 24, attr: 0 }] })
    if (url.includes('/fav/resource/list')) return ok({ info: { id: 1, mid: 24, attr: 0 },
      medias: [{ type: 2, bvid, page: 1, cid: 42 }] })
    if (url.includes('/view')) return ok(video)
    assert.ok(url.includes('/resource/deal'))
    assert.equal(options.form.csrf, logged.bili_jct)
    return ok({ v_voucher: 'private_ticket' }, -352)
  })
  try {
    await app.cap('auth').restoreSession(logged)
    const library = app.cap('library')
    const [track] = await library.getLikedSongs()
    await assert.rejects(app.cap('mutations').likeSong(track, false),
      e => e.code === 'verification-required' && e.details.stage === 'update')
    assert.equal((await library.getLikedSongs())[0].id, track.id)
    assert.equal(requests, 4)
  } finally { app.close() }
})

test('incomplete favorite lists and server errors do not become empty libraries or trigger a retry', async () => {
  for (const [response, code] of [
    [ok({}), 'invalid-response'], [ok({ list: [], count: 3 }), 'invalid-response'],
    [ok({ list: [null, {}] }), 'invalid-response'], [ok({ list: [{ id: 1, mid: 25 }] }), 'invalid-response'],
    [new Response('service unavailable', { status: 503 }), 'network']
  ]) {
    let attempts = 0
    const app = load(async () => { attempts++; return response })
    try {
      await app.cap('auth').restoreSession(logged)
      await assert.rejects(app.cap('library').getUserPlaylists(),
        e => e.code === code && e.details.stage === 'created' && e.details.httpStatus === response.status)
      assert.equal(attempts, 1)
    } finally { app.close() }
  }
})

test('terminal string flags stop pagination and broken video rows cannot clear saved songs', async () => {
  let requests = 0
  const app = load(async url => {
    requests++
    if (url.includes('created/list-all')) return ok({ list: [{ id: 1, mid: 24, attr: 0 }] })
    if (url.includes('collected/list')) return ok({ list: null, count: '0', has_more: '0' })
    return ok({ info: { id: 1, media_count: 1 }, medias: [{ type: 2, attr: 0 }], has_more: '0' })
  }, 'ios')
  try {
    await app.cap('auth').restoreSession(logged)
    const lib = app.cap('library')
    const [card] = await lib.getUserPlaylists()
    assert.equal(card.id, 'fav:1')
    assert.equal(card.trackCount, undefined)
    await assert.rejects(lib.getLikedSongs(), e => e.code === 'invalid-response' &&
      e.details.stage === 'contents' && e.details.httpStatus === 200 && e.details.biliCode === 0)
    assert.equal(requests, 3)
  } finally { app.close() }
})

test('UP, search, login, and recommendations isolate denials and never treat a missing challenge as a verification page', async () => {
  const failures = [
    ['artist', '/arc/search', 200, -352, {}, 'risk-control', app => app.cap('catalog').getArtistTracks({ id: '123', name: 'private_name' }, 5, 0)],
    ['search', '/search/type', 200, -401, {}, 'risk-control', app => app.cap('search').searchSongs('private_query', 1, 0)],
    ['search', '/search/type', 412, -352, { need_verify: true }, 'verification-required', app => app.cap('search').searchSongs('private_query', 1, 0)],
    ['smsCaptcha', '/captcha', 403, -400, {}, 'risk-control', app => app.cap('auth').sendSmsCode(phone)],
    ['smsCaptcha', '/captcha', 418, -412, {}, 'risk-control', app => app.cap('auth').sendSmsCode(phone)],
    ['qr', '/qrcode/generate', 412, -105, {}, 'verification-required', app => app.cap('auth').createQr()],
    ['recommendations', '/rcmd', 412, -352, { v_voucher: 'private_voucher' }, 'verification-required', app => app.cap('recommendations').getRecommendedSongs()],
    ['recommendations', '/rcmd', 200, -111, {}, 'csrf-failed', app => app.cap('recommendations').getRecommendedSongs()],
    ['recommendations', '/rcmd', 200, -101, {}, 'auth-required', app => app.cap('recommendations').getRecommendedSongs()],
    ['audio', '/playurl', 429, -509, {}, 'rate-limited', app => app.cap('playback.audio').getAudioSource(song, 'higher')],
    ['lyrics', '/player/wbi/v2', 200, -352, {}, 'risk-control', app => app.cap('lyrics').getLyrics(song)],
    ['comments', '/reply/action', 200, -111, {}, 'csrf-failed', app => app.cap('coda.comments').likeComment(song, '11', true)]
  ]
  for (const [stage, path, http, biliCode, data, expected, call] of failures) {
    let attempts = 0, opened = 0
    const open = () => { opened++; throw Error('unrequested UI') }
    const app = load(async (url, opts) => {
      if (url.includes('/nav')) return ok(nav)
      if (url.includes('/view')) return ok(video)
      if (url.includes('/fav/')) {
        assert.match(opts.headers.Cookie, /SESSDATA=test%2Cvalue/)
        return ok({ list: [] })
      }
      assert.ok(url.includes(path), stage)
      attempts++
      return Response.json({ code: biliCode, data, message: 'private_text' }, { status: http })
    }, 'android', { openPage: open, openExternal: open, openWebSession: open })
    try {
      await app.cap('auth').restoreSession(logged)
      for (let i = 0; i < 2; i++) await assert.rejects(call(app), e => {
        assertAndroidFailure(e, expected)
        assert.equal(e.details.stage, stage)
        assert.equal(e.details.httpStatus, http)
        assert.equal(e.details.biliCode, biliCode)
        assert.doesNotMatch(e.message + JSON.stringify(e.details), /private_|https:|B站验证|官网|网页登录|SESSDATA/)
        return true
      })
      assert.equal(attempts, 1, stage)
      await assert.rejects(app.cap('search').searchSongs('B站验证', 1, 0), /没有待处理/)
      assert.equal((await app.cap('library').getUserPlaylists()).length, 0)
      assert.equal(opened, 0)
    } finally { app.close() }
  }
})

test('account validation requires evidence of expiration and keeps uncertain sessions', async () => {
  for (const [status, code, data, expected] of [
    [401, -111, {}, 'unknown'], [401, null, {}, 'unknown'], [403, -352, {}, 'unknown'],
    [200, 0, {}, 'unknown'], [200, 0, { isLogin: false }, 'invalid'],
    [200, -101, {}, 'invalid'], [200, 0, { isLogin: true, mid: 24 }, 'valid']
  ]) {
    const app = load(async () => Response.json({ code, data }, { status }))
    try { assert.equal(await app.cap('auth').validate(logged), expected) }
    finally { app.close() }
  }
})

test('a blocked search page does not switch to an external browser, replay the query or hijack login', async () => {
  for (const platform of ['android', 'ios']) {
    let queries = 0, sessions = 0, external = 0
    const app = load(async () => {
      queries++
      return ok({ v_voucher: 'ticket' }, -352)
    }, platform, {
      async openPage() { throw Object.assign(Error(), { code: 'permission-denied' }) },
      async openWebSession(o) {
        sessions++
        if (o.url.startsWith('https://passport.')) throw Object.assign(Error(), { code: 'cancelled' })
        return { url: o.url, cookies: [] }
      },
      async openExternal() { external++ }
    })
    try {
      const auth = app.cap('auth')
      await auth.restoreSession(logged)
      const run = term => app.cap('search').searchSongs(term, 1, 0)
      await assert.rejects(run('private_term'), e => e.details.stage === 'search' && e.details.biliCode === -352)
      await assert.rejects(auth.webLogin(), { code: 'cancelled' })
      await assert.rejects(run('B站验证'), platform === 'ios' ? /未取得/ : /不允许/)
      await assert.rejects(run('another'), { code: 'verification-required' })
      assert.equal(sessions, platform === 'ios' ? 2 : 1)
      assert.equal(external, 0)
      assert.equal(queries, 1)
    } finally { app.close() }
  }
})

test('account checks share throttling only for the same session', async () => {
  let calls = 0
  const app = load(async (_, opts) => {
    calls++
    if (opts.headers.Cookie.includes('SESSDATA=fresh')) return ok({ isLogin: true, mid: 24 })
    return ok({}, -111)
  })
  try {
    const auth = app.cap('auth')
    const csrf = e => {
      assertAndroidFailure(e, 'csrf-failed')
      assert.equal(e.details.code, -111)
      assert.equal(e.details.stage, 'account')
      return true
    }
    await Promise.all([assert.rejects(auth.getProfile(logged), csrf), assert.rejects(auth.getMembership(logged), csrf)])
    assert.equal(await auth.validate(logged), 'unknown')
    assert.equal(calls, 1)
    assert.equal(await auth.validate({ ...logged, SESSDATA: 'fresh' }), 'valid')
    assert.equal(calls, 2)
  } finally { app.close() }
})

test('Android lyric follow-ups reuse only the just-checked recording and do not block the four search tabs', async () => {
  const remote = []
  const item = { ...song, title: '曲名（翻唱·现场）', artists: [{ name: '歌手' }], data: { versions: ['翻唱', '现场'] } }
  const app = load(async url => {
    if (url.includes('/view')) return ok(video)
    if (url.includes('/nav')) return ok(nav)
    if (url.includes('/player/wbi/v2')) return ok({ bvid, cid: 42 })
    if (url.includes('s.search.bilibili.com')) return ok({ tag: [{ value: '手动搜索' }] })
    const params = new URL(url).searchParams
    remote.push([params.get('keyword'), params.get('search_type')])
    return ok({ result: [{ ...video, title: '线上结果', videos: 1, duration: 100 }] })
  })
  try {
    await app.cap('auth').restoreSession(logged)
    const search = app.cap('search')
    assert.equal((await app.cap('lyrics').getLyrics(item)).lrc, undefined)
    const suggestions = search.suggestions('手动', 8)
    for (const keyword of ['曲名（翻唱·现场） 歌手', '曲名 歌手', '曲名']) {
      const page = await search.searchSongs(keyword, 20, 0)
      assert.equal(page.items[0].id, item.id)
      assert.equal(page.items[0].title, item.title)
    }
    assert.equal(remote.length, 0)
    assert.equal((await suggestions)[0], '手动搜索')
    await app.cap('lyrics').getLyrics(item)
    const [page] = await Promise.all([search.searchSongs('曲名', 30, 0), search.searchArtists('曲名', 20, 0),
      search.searchPlaylists('曲名', 20, 0), search.searchAlbums('曲名', 20, 0)])
    assert.equal(page.items[0].title, '线上结果')
    assert.equal((await search.searchSongs('曲名', 20, 0)).items[0].title, '线上结果')
    assert.deepEqual(remote.map(row => row[1]).sort(), ['bili_user', 'video'])
  } finally { app.close() }
})

test('lyrics cannot intercept unrelated, explicitly scoped, other-session or non-Android searches', async () => {
  for (const [platform, term, reset] of [['android', '曲名 其他人'], ['android', '全站:曲名'],
    ['android', '曲名', true], ['ios', '曲名']]) {
    let attempts = 0
    const app = load(async url => {
      if (url.includes('/view')) return ok(video)
      if (url.includes('/nav')) return ok(nav)
      if (url.includes('/player/wbi/v2')) return ok({ bvid, cid: 42 })
      attempts++
      return ok({ result: [] })
    }, platform)
    try {
      await app.cap('auth').restoreSession(logged)
      await app.cap('lyrics').getLyrics(song)
      if (reset) await app.cap('auth').restoreSession(logged)
      const page = await app.cap('search').searchSongs(term, 20, 0)
      assert.equal(page.items.length, 0)
      assert.equal(attempts, 1)
    } finally { app.close() }
  }
})

test('a search denial is reported once with Android-compatible diagnostics and no retry across tabs', async () => {
  let sent = 0
  const notices = []
  const app = load(async () => {
    sent++
    return Response.json({ code: -412, message: 'secret' }, { status: 412 })
  }, 'android', { toast(message) { notices.push(message) } })
  try {
    await app.cap('auth').restoreSession(logged)
    const search = app.cap('search')
    const results = await Promise.allSettled(['searchSongs', 'searchArtists', 'searchAlbums', 'searchPlaylists']
      .map(method => search[method]('private_keyword', 20, 0)))
    for (const { reason } of results) {
      assertAndroidFailure(reason, 'risk-control')
      assert.equal(reason.details.httpStatus, 412)
      assert.equal(reason.details.code, -412)
      assert.doesNotMatch(reason.message + JSON.stringify(reason.details), /secret|private_keyword|B站验证/)
    }
    assert.equal(sent, 1)
    assert.equal(notices.length, 1)
  } finally { app.close() }
})
