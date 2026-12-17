import { Client, code, numberId } from './client'
import { view } from './tracks'

// The Web and iPhone APIs issue different signed addresses for the same
// DASH representation. Never edit a signature or send Web cookies to gRPC.
const endpoint = 'https://grpc.biliapi.net/bilibili.app.playerunite.v1.Player/PlayViewUnite'
type Audio = { id: number; size: number; urls: string[] }
type Field = number | Uint8Array

// Only the unsigned and length-delimited protobuf fields used by PlayViewUnite.
function uint(n: number): number[] {
  if (!Number.isSafeInteger(n) || n < 0) throw RangeError('Invalid integer')
  return n < 128 ? [n] : [128 + n % 128, ...uint(Math.floor(n / 128))]
}
function message(...fields: [number, number | string | number[]][]) {
  const out: number[] = []
  for (const [key, value] of fields) {
    if (typeof value === 'number') out.push(...uint(key * 8), ...uint(value))
    else {
      // All outgoing strings are ASCII protocol constants.
      const bytes = typeof value === 'string' ? Array.from(value, c => c.charCodeAt(0)) : value
      out.push(...uint(key * 8 + 2), ...uint(bytes.length), ...bytes)
    }
  }
  return out
}

function parse(bytes: Uint8Array, visit: (key: number, value: Field) => void) {
  let at = 0
  function next() {
    let n = 0
    for (let shift = 0; shift < 70 && at < bytes.length; shift += 7) {
      const b = bytes[at++]
      n += (b & 127) * 2 ** shift
      if (b < 128 && Number.isSafeInteger(n)) return n
    }
    throw RangeError('Invalid varint')
  }
  while (at < bytes.length) {
    const tag = next(), key = Math.floor(tag / 8), type = tag % 8
    if (!key) throw RangeError('Invalid tag')
    if (type === 0) visit(key, next())
    else {
      const length = type === 2 ? next() : type === 1 ? 8 : type === 5 ? 4 : -1
      if (length < 0 || length > bytes.length - at) throw RangeError('Invalid length')
      if (type === 2) visit(key, bytes.subarray(at, at + length))
      at += length
    }
  }
}

function audioTracks(api: Client, bytes: Uint8Array, durationMs: number) {
  if (bytes.length < 5 || bytes.length > 1024 * 1024 || bytes[0] !== 0 ||
      new DataView(bytes.buffer, bytes.byteOffset, 5).getUint32(1) !== bytes.length - 5) return []
  const tracks: Audio[] = []
  let duration = 0
  parse(bytes.subarray(5), (key, info) => {
    if (key !== 1 || typeof info === 'number') return
    parse(info, (field, value) => {
      if (field === 3 && typeof value === 'number') duration = value
      if (field !== 6 || typeof value === 'number' || tracks.length >= 12) return
      const track: Audio = { id: 0, size: 0, urls: [] }
      parse(value, (tag, v) => {
        if (tag === 1 && typeof v === 'number') track.id = v
        if (tag === 7 && typeof v === 'number') track.size = v
        if ((tag === 2 || tag === 3) && typeof v !== 'number' && v.length <= 16384 && track.urls.length < 4)
          track.urls.push(api.coda.codec.utf8.decode(v))
      })
      if (track.id && track.size >= 4096) tracks.push(track)
    })
  })
  return duration === durationMs ? tracks : []
}

export function iphoneAudio(api: Client, bvid: string, cid: string, aid: unknown, durationMs: number) {
  const group = 'dash:' + bvid + ':' + cid
  return api.memo('iphone:' + group, 120000, async () => {
    try {
      const av = numberId(aid) || numberId((await view(api, bvid)).aid)
      if (!av || !Number.isSafeInteger(+av) || !Number.isSafeInteger(+cid)) return []
      const vod = message([1, +av], [2, +cid], [3, 80], [5, 4048], [7, 2], [8, 1])
      const request = message([1, vod], [2, 'main.ugc-video-detail.0.0'])
      const body = new Uint8Array(5 + request.length)
      new DataView(body.buffer).setUint32(1, request.length)
      body.set(request, 5)
      const metadata = message([2, 'iphone'], [3, 'phone'], [7, 'ios'])
      const response = await api.fetch(endpoint, {
        method: 'POST', body, timeout: 3800, userAgent: 'Coda/1 (iOS)',
        headers: { 'Content-Type': 'application/grpc', 'grpc-accept-encoding': 'identity',
          'x-bili-metadata-bin': api.coda.codec.base64.encode(new Uint8Array(metadata)) }
      }, true)
      const status = response.headers.get('grpc-status')
      if (!response.ok || status && status !== '0' ||
          !response.headers.get('content-type')?.toLowerCase().startsWith('application/grpc')) return []
      const bytes = await response.bytes()
      api.check()
      return audioTracks(api, bytes, durationMs)
    } catch (e) {
      api.check()
      if (!(e instanceof RangeError) && !['network', 'permission-denied', 'rate-limited', 'risk-control'].includes(code(e) || '')) throw e
      // This optional route may be unavailable on older hosts or networks.
      return []
    }
  }, group)
}
