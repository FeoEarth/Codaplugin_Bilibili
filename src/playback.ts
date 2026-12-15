import type { AudioSource, Capabilities, ForeignSong, Quality, Song } from '../sdk/coda'
import { Client, code, list, type Row, UA, web } from './client'
import { identity } from './tracks'
import { iphoneAudio } from './ios'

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
  const nativeUA = android ? 'Coda Android' : platform === 'windows' ? 'okhttp/5.1.0' : 'Coda/1 CFNetwork Darwin'
  const preferred = new Map<string, number>()
  const last = new Map<string, string>()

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

  async function probe(url: string, stream: Stream, withHeaders: boolean) {
    try {
      const read = (Range: string) => api.fetch(url, {
        userAgent: withHeaders ? UA : nativeUA, timeout: 2700,
        headers: { ...(withHeaders ? web : {}), Range }
      }, true)
      const res = await read('bytes=0-4095')
      if (res.status !== 206) return
      const range = /^bytes 0-4095\/(\d+)$/i.exec(res.headers.get('content-range') || '')
      const size = Number(range?.[1])
      if (!Number.isSafeInteger(size) || size < 4096 || (stream.expectedSize && size !== stream.expectedSize)) return
      const bytes = await res.bytes()
      if (bytes.length !== 4096 || !audioInit(bytes, stream.codec)) return
      // Some CDNs serve bounded ranges but reject bytes=N- (even with a
      // Referer). Only the Android adapter opts into bounded player reads.
      if (!android) {
        const start = size - 1024
        const tail = await read('bytes=' + start + '-')
        if (tail.status !== 206 || tail.headers.get('content-range') !==
          'bytes ' + start + '-' + (size - 1) + '/' + size || (await tail.bytes()).length !== 1024) return
      }
      return size
    } catch (e) {
      if (code(e) !== 'network' && code(e) !== 'rate-limited') throw e
    }
  }

  async function choose(stream: Stream, stopAt: number, withHeaders: boolean, previous?: string) {
    const host = (s: string) => s.split('/')[2]
    const rank = (s: string) => (preferred.get(host(s)) || 0) - (previous && host(previous) === host(s) ? 10 : 0)
    const urls = stream.urls.filter(u => deadline(u) > Date.now() + safety).sort((a, b) => rank(b) - rank(a))
    for (const url of urls) {
      if (Date.now() > stopAt) return
      const size = await probe(url, stream, withHeaders)
      api.check()
      if (!withHeaders) preferred.set(host(url), size ? 1 : -1)
      if (!size) continue
      const { durationMs, codec } = stream
      const bitrate = Math.round(size * 8000 / durationMs)
      const quality = codec === 'AAC' ? tier(bitrate) : 'lossless'
      const source: AudioSource & { boundedRanges?: boolean } = {
        url, durationMs, quality, bitrate, size, format: codec === 'AAC' ? 'm4a' : 'flac', title: title(codec, bitrate)
      }
      // Opt in only on the Android host that understands boundedRanges.
      if (android) source.boundedRanges = true
      return source
    }
  }

  async function nativeIOS(stream: Stream, rows: Stream[], bvid: string, cid: string, aid: unknown, stopAt: number) {
    // A guest mobile reply cannot grant account-only FLAC. Try the authorized
    // original first, then the highest playable AAC at its actual quality.
    if (stream.codec === 'FLAC') {
      const original = await choose(stream, stopAt, false)
      if (original) return original
    }
    const aac = stream.codec === 'AAC' ? stream : rows.filter(s => s.codec === 'AAC').pop()
    if (!aac?.id || Date.now() >= stopAt) return
    const mobile = await iphoneAudio(api, bvid, cid, aid, aac.durationMs)
    const track = mobile.find(t => t.id === aac.id)
    if (!track) return
    // WBI is authoritative for access and quality. Match the exact media path
    // too, so a stale aid or a different language track cannot win.
    const path = (u: string) => u.slice(u.indexOf('/', 8)).split('?')[0]
    const urls = track.urls.filter(valid).filter(u => aac.urls.some(w => path(w) === path(u)))
    return choose({ ...aac, urls, expectedSize: track.size }, stopAt, false)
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
        if (failed) preferred.set(failed.split('/')[2], -1)
      }
      return api.memo(key, 10000, async () => {
        const stopAt = Date.now() + 16000
        const index = tiers.indexOf(quality)
        for (let n = 0; n < 2 && Date.now() < stopAt; n++) {
          const rows = await getStreams(song, retry || n > 0)
          const stream = rows.filter(s => index < 0 || tiers.indexOf(s.quality) <= index).pop() || rows[0]
          const previous = retry ? last.get(key) : undefined
          const ios = platform === 'ios'
          let answer = ios ? await nativeIOS(stream, rows, bvid, cid, song.data?.aid, stopAt) : undefined
          if (!answer && !(ios && stream.codec === 'FLAC')) answer = await choose(stream, stopAt, false, previous)
          // Keep the existing fallback for hosts that can supply Web headers.
          answer ??= await choose(stream, stopAt, true, previous)
          if (!answer) continue
          if (last.size >= 24) last.delete(last.keys().next().value!)
          last.set(key, answer.url)
          return answer
        }
        api.fail('no-stream', '主备音频地址均无法分段读取，请检查媒体域名权限或稍后重试')
      }, key)
    }
  }
}
