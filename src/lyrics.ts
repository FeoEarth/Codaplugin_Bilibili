import type { Capabilities, Lyrics, Song } from '../sdk/coda'
import { Client, code, list, type Row, web } from './client'
import { identity, text, view } from './tracks'

function lrc(raw: unknown, duration: number) {
  if (typeof raw !== 'string') return
  const offset = Number(/^\s*\[offset:\s*([+-]?\d+)\s*\]/im.exec(raw)?.[1] || 0)
  const rows: Row[] = []
  for (const line of raw.trim().split(/\r\n?|\n/)) {
    const match = /^\s*((?:\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\]\s*)+)(.*)$/.exec(line)
    if (!match || !match[2].trim()) continue
    for (const [, m, s, fraction] of match[1].matchAll(/\[(\d+):(\d+)(?:[.:](\d+))?\]/g)) {
      const from = Number(m) * 60 + Number(s) + (Number((fraction || '').padEnd(3, '0')) - offset) / 1000
      rows.push({ from, content: match[2] })
    }
  }
  return timed(rows.sort((a, b) => a.from - b.from), duration)
}

function timed(rows: Row[], duration: number) {
  if (!Number.isFinite(duration) || duration <= 0) return
  let previous = -1
  let lastWords = ''
  const lines: string[] = []
  const pad = (v: number, digits = 2) => String(v).padStart(digits, '0')
  for (const row of rows) {
    const words = text(row.content)
    const ms = Math.round(row.from * 1000)
    if (!words || (ms === previous && words === lastWords)) continue
    if (!Number.isFinite(row.from) || ms <= previous || ms > (duration + 2) * 1000) return
    previous = ms
    lastWords = words
    lines.push('[' + pad(Math.floor(ms / 60000)) + ':' + pad(Math.floor(ms / 1000) % 60) +
      '.' + pad(ms % 1000, 3) + ']' + words)
  }
  if (lines.length >= 3) return lines.join('\n')
}

function fileURL(raw: unknown) {
  if (typeof raw !== 'string') return
  const url = raw.replace(/^(?:http:)?\/\//, 'https://')
  if (/^https:\/\/[a-z0-9-]+\.(?:hdslb|biliimg)\.com\/bfs\/[^#\s\\]+$/i.test(url)) return url
}

async function lyricFile(api: Client, url?: string) {
  if (!url) return
  const res = await api.fetch(url, { headers: web })
  if (res.ok && Number(res.headers.get('content-length')) <= 524288) {
    const content = await res.text()
    if (content.length <= 524288) return content.replace(/^\uFEFF/, '')
  }
}

const label = /歌[词詞]|\b(?:lyrics?|lrc)\b/i

async function lyricTracks(api: Client, rows: Row[], duration: number): Promise<Lyrics> {
  const original = new Set<string>(), translated = new Set<string>(), romanized = new Set<string>()
  for (const row of rows) {
    const title = [row.lan_doc, row.title].map(text).join(' ')
    if (Number(row.type || 0) !== 0 || Number(row.ai_type || 0) !== 0 || /^ai-/i.test(row.lan) ||
        !label.test(title) || /自动|自動|机翻|機翻|[无無非]歌[词詞]|歌[词詞](?:解说|解析)|\b(?:ai|auto|no lyrics)\b/i.test(title)) continue
    const url = fileURL(row.subtitle_url)
    if (!url) continue
    if (/罗马|羅馬|拼音|romaji|romaniz|pinyin/i.test(title)) romanized.add(url)
    else if (/翻译|译文|翻譯|譯文|translation/i.test(title)) translated.add(url)
    else original.add(url)
  }
  // If the first labelled track is malformed, allow one other primary
  // track. Never use a translation or an ordinary caption as the original.
  const seen = new Set<string>()
  async function read(urls: Set<string>, limit: number) {
    for (const url of urls) {
      if (seen.has(url)) continue
      if (limit-- === 0) break
      seen.add(url)
      try {
        const content = await lyricFile(api, url)
        if (!content) continue
        const result = timed(list(JSON.parse(content)?.body), duration)
        if (result) return result
      } catch (e) {
        api.check()
        if (!(e instanceof SyntaxError) && code(e) !== 'network') throw e
      }
    }
  }
  const main = await read(original, 2)
  if (!main) return {}
  const out: Lyrics = { lrc: main }
  const [translation, romanization] = await Promise.all([read(translated, 1), read(romanized, 1)])
  if (translation && translation !== main) out.translation = translation
  if (romanization && romanization !== main && romanization !== translation) out.romanization = romanization
  return out
}

// Coda Android 0.1.7 asks for the current recording again after getLyrics,
// using 20 hits at offset 0. Its search UI asks for 30. The SDK has no
// purpose field, so also require the same title/credit and a short window.
// Keep the real BV+CID and version, never infer lyrics from the search term.
export class LyricLookups {
  private recent?: { song: Song; terms: Set<string>; until: number }

  remember(song: Song) {
    const title = song.title.trim().replace(/\s+/g, ' ')
    const artist = typeof song.artists === 'string' ? song.artists.split(' / ')[0] : song.artists?.[0]?.name
    const tags = song.data?.versions
    const suffix = Array.isArray(tags) ? '（' + tags.filter(t => t !== 'MV').join('·') + '）' : ''
    const base = suffix && title.endsWith(suffix) ? title.slice(0, -suffix.length).trim() : title
    const terms = new Set([title, base].filter(Boolean))
    if (artist) for (const name of [...terms]) terms.add((name + ' ' + artist).trim().replace(/\s+/g, ' '))
    this.recent = { song, terms, until: Date.now() + 3000 }
  }

  take(keyword: string, limit: number, offset: number) {
    const entry = this.recent
    if (!entry || limit !== 20 || offset !== 0) return
    if (entry.until <= Date.now()) { this.recent = undefined; return }
    if (entry.terms.delete(keyword)) return entry.song
  }
}

export function lyrics(api: Client, lookups?: LyricLookups): NonNullable<Capabilities['lyrics@1']> {
  async function load(bvid: string, cid: string): Promise<Lyrics | undefined> {
    const video = await view(api, bvid)
    const part = list(video.pages).find(p => String(p.cid) === cid)
    if (!part) return
    const duration = Number(part.duration)
    if (!Number.isFinite(duration) || duration <= 0) return
    if (video.pages.length === 1 && (label.test(video.desc) || /^\s*\[(?:ti|ar):[^\]\n]+\]/im.test(video.desc))) {
      const embedded = lrc(video.desc, duration)
      if (embedded) return { lrc: embedded }
    }
    // An AU link by itself does not establish that it is the same take.
    const au = /(?:bilibili\.com\/audio\/|\b)au([1-9]\d{0,12})\b/i.exec(video.desc)?.[1]
    if (au) {
      try {
        const result = await api.fetch('https://www.bilibili.com/audio/music-service-c/web/song/info?sid=' + au, { headers: web }, false, 'lyrics')
        const info = await api.read('lyrics', result)
        if (String(info?.cid) === cid && String(info.aid) === String(video.aid) && Math.abs(info.duration - duration) <= 2) {
          const official = lrc(await lyricFile(api, fileURL(info.lyric)), duration)
          if (official) return { lrc: official }
        }
      } catch (e) { if (!['network', 'unavailable', 'not-found'].includes(code(e) || '')) throw e }
    }
    const data = await api.get('player/wbi/v2', { bvid, cid }, { sign: true, ttl: 300000 })
    if (String(data.cid) !== cid || data.bvid !== bvid) return
    if (data.need_login_subtitle) return {}
    return lyricTracks(api, list(data.subtitle?.subtitles), duration)
  }
  return {
    async getLyrics(song) {
      const { bvid, cid } = identity(api, song)
      const result = await api.memo('lyrics:' + bvid + ':' + cid, 0, () => load(bvid, cid))
      api.check()
      if (result && !result.lrc && song.title) lookups?.remember(song)
      return result ?? {}
    }
  }
}
