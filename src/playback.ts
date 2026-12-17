import type { AudioSource, Capabilities, ForeignSong, Quality, Song } from '../sdk/coda'
import { Client, code, list, type Row, UA, web } from './client'
import { identity } from './tracks'
import { iphoneAudio } from './ios'
import { appleLayout, maxInlineBytes, toADTS } from './adts'

type Input = Song | ForeignSong
type Stream = {
  id: number
  expectedSize?: number
  urls: string[]
  codec: 'AAC' | 'FLAC'
  bitrate: number
  quality: Quality
  actual: Quality
  durationMs: number
}
const tiers: Quality[] = ['standard', 'higher', 'exhigh', 'lossless']
const safety = 90000

function valid(url: unknown): url is string {
  return typeof url === 'string' && url.length <= 16384 &&
    /^https:\/\/(?:[a-z0-9-]+\.(?:bilivideo\.(?:com|cn)|bilivideo\.net)|upos-[\w-]+\.akamaized\.net)\/[^#\s\\]+$/i.test(url)
}
function deadline(url: string) {
  const exp = /[?&](?:deadline|expires?)=(\d+)(?:&|$)/.exec(url)?.[1]
  return exp ? Number(exp) * (exp.length <= 10 ? 1000 : 1) : Infinity
}
function tier(bps: number): Quality {
  return bps <= 128000 ? 'standard' : bps <= 192000 ? 'higher' : 'exhigh'
}
function title(codec: string, bitrate: number) {
  return codec + (bitrate > 0 ? ' · ' + Math.round(bitrate / 1000) + ' kbps' : '')
}
function streams(api: Client, result: Row, song: Input) {
  const { dash } = result
  if (result.is_preview || result.isPreview || result.is_drm || result.drm_tech_type > 0 ||
      result.has_paid === false && result.preview_duration > 0)
    api.fail('no-stream', '当前账号只能试听或音轨受保护')
  const durationMs = Math.round(Number(result.timelength || dash?.duration * 1000))
  if (!dash || !(durationMs > 0)) api.fail('no-stream', '没有可用的独立音轨，请检查播放权限')
  if (song.durationMs && Math.abs(song.durationMs - durationMs) > Math.max(3000, song.durationMs * 0.015))
    api.fail('no-stream', '分 P 时长不符，已停止取流')
  const unique = new Map<string, Stream>()
  for (const a of [...list(dash.audio), ...list([dash.flac?.audio])]) {
    const codec = /^mp4a\.40\./i.test(a.codecs) ? 'AAC' : /^flac$/i.test(a.codecs) ? 'FLAC' : null
    if (!codec || !/^audio\/mp4/i.test(a.mimeType || a.mime_type) || a.drm || a.contentProtection || a.width || a.height) continue
    const bitrate = Math.round(a.bandwidth)
    if (!(bitrate > 0 && bitrate < 20000000)) continue
    const quality = codec === 'FLAC' ? 'lossless' : tier(bitrate)
    const backups = a.backupUrl || a.backup_url
    const urls = [...new Set([a.baseUrl || a.base_url, ...(Array.isArray(backups) ? backups : [])].filter(valid))].slice(0, 4)
    if (!urls.length) continue
    const key = codec + ':' + (a.id || bitrate)
    unique.set(key, { id: Number(a.id), codec, urls, bitrate, quality, actual: quality, durationMs })
  }
  // Expose distinct DASH encodings even if two fall in the same Coda
  // bitrate band. The selector is a slot, actual is the measured tier.
  const sorted = [...unique.values()].sort((a, b) => a.bitrate - b.bitrate)
  const ordered = sorted.filter(s => s.codec === 'AAC').slice(-3)
  if (new Set(ordered.map(s => s.quality)).size < ordered.length) {
    ordered.forEach((s, i) => { s.quality = tiers[i] })
  }
  const lossless = sorted.filter(s => s.codec === 'FLAC').pop()
  if (lossless) ordered.push(lossless)
  if (!ordered.length) api.fail('no-stream', '没有可供原生播放器使用的 AAC 或 FLAC 音轨')
  return ordered
}

function audioInit(data: Uint8Array, codec: Stream['codec']) {
  // A DASH URL can have video/mp4 as its HTTP type even for audio. Check the
  // actual initialization boxes, not just the URL suffix or MIME type.
  const head = String.fromCharCode(...data.subarray(0, 4096))
  const header = head.split('moof', 1)[0]
  return header.slice(4, 8) === 'ftyp' && header.includes('moov') && header.includes('soun') &&
    !header.includes('vide') && !header.includes('enca') && !header.includes('pssh') &&
    header.includes(codec === 'AAC' ? 'mp4a' : 'fLaC')
}

export function playback(api: Client): NonNullable<Capabilities['playback.audio@1']> {
  const platform = String(api.coda.device.platform).toLowerCase()
  const android = platform === 'android'
  const mac = platform === 'macos'
  const apple = mac || platform === 'ios'
  const nativeUA = android ? 'Coda Android' : platform === 'windows' ? 'okhttp/5.1.0' : 'Coda/1 CFNetwork Darwin'
  const preferred = new Map<string, number>()
  const last = new Map<string, { host: string; until: number }>()
  const host = (url: string) => url.split('/')[2]

  async function getStreams(song: Input, fresh = false) {
    const { bvid, cid } = identity(api, song)
    const key = 'dash:' + bvid + ':' + cid
    if (fresh) api.invalidate(key)
    return api.memo(key, 120000, async () => {
      const params = { bvid, cid, fnval: 4048, fnver: 0, fourk: 1, qn: 80 }
      const result = await api.get('player/wbi/playurl', params, { sign: true, priority: true, ttl: 0 })
      return streams(api, result, song)
    }, key)
  }

  // Avoid holding several complete tracks at once. A cancelled host call may
  // drop its JS promise without settling, so the reservation must expire.
  let reservedUntil = 0
  async function inline(url: string, size: number, durationMs: number, headers: Record<string, string>,
    userAgent: string, stopAt: number) {
    while (reservedUntil > Date.now() && Date.now() < stopAt) {
      await new Promise(resolve => setTimeout(resolve, 80))
      api.check()
    }
    const timeout = Math.min(12000, stopAt - Date.now())
    if (timeout <= 0) return
    const lease = Date.now() + timeout + 500
    reservedUntil = lease
    try {
      const res = await api.fetch(url, { userAgent, timeout, headers: { ...headers, Range: 'bytes=0-' } }, true)
      if (res.status !== 206 || res.headers.get('content-range') !== 'bytes 0-' + (size - 1) + '/' + size) return
      const bytes = await res.bytes()
      api.check()
      if (bytes.length !== size || !audioInit(bytes, 'AAC')) return
      const result = toADTS(bytes, durationMs)
      if (!result) return
      return { url: 'data:audio/aac;base64,' + api.coda.codec.base64.encode(result.audio),
        format: 'aac', size: result.audio.length, durationMs: result.durationMs }
    } finally {
      if (reservedUntil === lease) reservedUntil = 0
    }
  }

  async function probe(url: string, stream: Stream, withHeaders: boolean, stopAt: number) {
    try {
      const headers: Record<string, string> = withHeaders ? web :
        apple ? { Accept: '*/*', 'Icy-MetaData': '1', 'Accept-Encoding': 'identity' } : {}
      const read = (Range: string) => {
        const timeout = Math.min(2700, stopAt - Date.now())
        if (timeout <= 0) return
        return api.fetch(url, { userAgent: withHeaders ? UA : nativeUA, timeout, headers: { ...headers, Range } }, true)
      }
      const res = await read('bytes=0-4095')
      if (res?.status !== 206) return
      const range = /^bytes 0-4095\/(\d+)$/i.exec(res.headers.get('content-range') || '')
      const size = Number(range?.[1])
      if (!Number.isSafeInteger(size) || size < 4096 || (stream.expectedSize && size !== stream.expectedSize)) return
      const bytes = await res.bytes()
      if (bytes.length !== 4096 || !audioInit(bytes, stream.codec)) return
      if (apple && stream.codec === 'AAC' && size <= maxInlineBytes && appleLayout(bytes)) {
        const local = await inline(url, size, stream.durationMs, headers, withHeaders ? UA : nativeUA, stopAt)
        if (local) return { size, local }
      }
      // Some CDNs serve bounded ranges but reject bytes=N- (even with a
      // Referer). Only the Android adapter opts into bounded player reads.
      if (!android) {
        const start = size - 1024
        const tail = await read('bytes=' + start + '-')
        if (tail?.status !== 206 || tail.headers.get('content-range') !==
          'bytes ' + start + '-' + (size - 1) + '/' + size || (await tail.bytes()).length !== 1024) return
      }
      return { size }
    } catch (e) {
      if (!['network', 'rate-limited', 'risk-control'].includes(code(e) || '')) throw e
    }
  }

  async function choose(stream: Stream, stopAt: number, withHeaders: boolean, previous?: string) {
    const rank = (s: string) => (preferred.get(host(s)) || 0) - (previous === host(s) ? 10 : 0)
    const urls = stream.urls.filter(u => deadline(u) > Date.now() + safety && (!mac || host(u) !== previous))
      .sort((a, b) => rank(b) - rank(a))
    for (const url of urls) {
      if (Date.now() > stopAt) return
      const hit = await probe(url, stream, withHeaders, stopAt)
      api.check()
      if (!withHeaders) preferred.set(host(url), hit ? 1 : -1)
      if (!hit) continue
      const { size, local } = hit
      const { durationMs, codec } = stream
      const bitrate = Math.round(size * 8000 / durationMs)
      const quality = codec === 'AAC' ? tier(bitrate) : 'lossless'
      const source: AudioSource & { boundedRanges?: boolean } = {
        url, durationMs, quality, bitrate, size, format: codec === 'AAC' ? 'm4a' : 'flac', title: title(codec, bitrate)
      }
      if (local) return { ...source, ...local }
      // Opt in only on the Android host that understands boundedRanges.
      if (android) source.boundedRanges = true
      return source
    }
  }

  async function nativeApple(stream: Stream, rows: Stream[], bvid: string, cid: string, aid: unknown,
    stopAt: number, previous?: string) {
    // A guest mobile reply cannot grant account-only FLAC. Try the authorized
    // original first, then the highest playable AAC at its actual quality.
    if (stream.codec === 'FLAC') {
      const original = await choose(stream, stopAt, false, previous)
      if (original) return original
    }
    const candidates = rows.slice(0, rows.indexOf(stream) + 1).reverse().filter(s => s.codec === 'AAC')
    if (!candidates.length || Date.now() >= stopAt) return
    // Both Apple players open audio without the Bilibili web headers.
    // Only accept an app URL for the exact representation authorized by WBI.
    const mobile = candidates.some(s => s.id) ? await iphoneAudio(api, bvid, cid, aid, stream.durationMs) : []
    const path = (u: string) => u.slice(u.indexOf('/', 8)).split('?')[0]
    for (const aac of candidates) {
      if (Date.now() >= stopAt) return
      const track = mobile.find(t => t.id === aac.id)
      if (track) {
        const urls = track.urls.filter(valid).filter(u => aac.urls.some(w => path(w) === path(u)))
        const source = await choose({ ...aac, urls, expectedSize: track.size }, stopAt, false, previous)
        if (source) return source
      }
      const direct = await choose(aac, stopAt, false, previous)
      if (direct) return direct
    }
  }

  return {
    namesOwnTiers: true, qualities: tiers, timeoutMs: 20000,
    async qualityOptions(song) {
      const rows = await getStreams(song)
      return rows.map(({ quality, actual, codec, bitrate }) => ({ quality, actual, title: title(codec, bitrate) }))
    },
    async getAudioSource(song, quality) {
      const { bvid, cid } = identity(api, song)
      const key = 'source:' + bvid + ':' + cid + ':' + quality
      const retry = android && (song as Input & { refreshAudio?: boolean }).refreshAudio === true
      if (retry) {
        api.invalidate(key)
        const failed = last.get(key)
        if (failed) preferred.set(failed.host, -1)
      }
      // Swift passes no failure flag. Coalesce concurrent calls on Mac, but
      // a new resolution after opening the stream should try another CDN.
      return api.memo(key, mac ? 0 : 10000, async () => {
        const stopAt = Date.now() + 16000
        const recent = last.get(key)
        const index = tiers.indexOf(quality)
        for (let n = 0; n < 2 && Date.now() < stopAt; n++) {
          // If there was only one CDN, permit it again after refreshing
          // both sets of signed addresses on the second pass.
          const previous = recent && (retry || mac && n === 0 && recent.until > Date.now()) ? recent.host : undefined
          const rows = await getStreams(song, retry || n > 0)
          const stream = rows.filter(s => index < 0 || tiers.indexOf(s.quality) <= index).pop() || rows[0]
          let answer = apple
            ? await nativeApple(stream, rows, bvid, cid, song.data?.aid, stopAt, previous)
            : await choose(stream, stopAt, false, previous)
          // A successful browser-only probe cannot make that URL usable by stock macOS.
          if (!answer && !mac) answer = await choose(stream, stopAt, true, previous)
          if (!answer) continue
          if (answer.url.startsWith('data:')) {
            // Merge in-flight calls only. Never retain Base64 in the URL cache.
            api.invalidate(key)
            last.delete(key)
            return answer
          }
          if (android || mac) {
            last.delete(key)
            if (last.size >= 24) last.delete(last.keys().next().value!)
            last.set(key, { host: host(answer.url), until: Date.now() + 10000 })
          }
          return answer
        }
        api.fail('no-stream', '主备音频地址均无法分段读取，请检查媒体域名权限或稍后重试')
      }, key)
    }
  }
}
