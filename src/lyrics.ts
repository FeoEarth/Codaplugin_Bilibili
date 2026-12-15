import type { Capabilities } from '../sdk/coda'
import { Client, code, list, type Row, web } from './client'
import { identity, text, view } from './tracks'

function lrc(raw: unknown, duration: number) {
  if (typeof raw !== 'string') return
  const offset = Number(/^\s*\[offset:\s*([+-]?\d+)\s*\]/im.exec(raw)?.[1] || 0)
  const rows: Row[] = []
  for (const line of raw.trim().split(/\r?\n/)) {
    const match = /^\s*((?:\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\])+)([^\r\n]*)$/.exec(line)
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
  const lines: string[] = []
  const pad = (v: number, digits = 2) => String(v).padStart(digits, '0')
  for (const row of rows) {
    const words = text(row.content)
    const ms = Math.round(row.from * 1000)
    if (!words || !Number.isFinite(row.from) || ms <= previous || ms > (duration + 2) * 1000) return
    previous = ms
    lines.push('[' + pad(Math.floor(ms / 60000)) + ':' + pad(Math.floor(ms / 1000) % 60) +
      '.' + pad(ms % 1000, 3) + ']' + words)
  }
  if (lines.length >= 3) return lines.join('\n')
}

async function lyricFile(api: Client, raw: unknown) {
  if (typeof raw !== 'string') return
  const url = raw.replace(/^(?:http:)?\/\//, 'https://')
  if (!/^https:\/\/[a-z0-9-]+\.(?:hdslb|biliimg)\.com\/bfs\/[^#\s\\]+$/i.test(url)) return
  const res = await api.fetch(url, { headers: web })
  if (res.ok && Number(res.headers.get('content-length')) <= 524288) {
    const content = await res.text()
    if (content.length <= 524288) return content
  }
}

export function lyrics(api: Client): NonNullable<Capabilities['lyrics@1']> {
  return {
    async getLyrics(song) {
      const { bvid, cid } = identity(api, song)
      const video = await view(api, bvid)
      const part = list(video.pages).find(p => String(p.cid) === cid)
      if (!part) return {}
      const duration = Number(part.duration)
      const label = /歌词|歌詞|\b(?:lyrics?|lrc)\b/i
      if (video.pages.length === 1 && label.test(video.desc)) {
        const embedded = lrc(video.desc, duration)
        if (embedded) return { lrc: embedded }
      }
      // An AU link by itself does not establish that it is the same take.
      const au = /(?:bilibili\.com\/audio\/|\b)au([1-9]\d{0,12})\b/i.exec(video.desc)?.[1]
      if (au) {
        try {
          const result = await api.fetch('https://www.bilibili.com/audio/music-service-c/web/song/info?sid=' + au, { headers: web })
          const info = result.ok ? (await result.json())?.data : undefined
          if (String(info?.cid) === cid && String(info.aid) === String(video.aid) && Math.abs(info.duration - duration) <= 2) {
            const official = lrc(await lyricFile(api, info.lyric), duration)
            if (official) return { lrc: official }
          }
        } catch (e) { if (code(e) !== 'network') throw e }
      }
      const data = await api.get('player/wbi/v2', { bvid, cid }, { sign: true, ttl: 300000 })
      if (String(data.cid) !== cid || data.bvid !== bvid || data.need_login_subtitle) return {}
      const lyricTracks = list(data.subtitle?.subtitles).filter(s =>
        Number(s.type || 0) === 0 && Number(s.ai_type || 0) === 0 && !/^ai-/i.test(s.lan) &&
        (label.test(s.lan_doc) || label.test(s.title)))
      const translated = (s: Row) => /翻译|译文|翻譯|譯文|translation/i.test(s.lan_doc + ' ' + s.title)
      async function read(s: Row) {
        const content = await lyricFile(api, s.subtitle_url)
        if (!content) return
        try { return timed(list(JSON.parse(content)?.body), duration) } catch { return }
      }
      const primary = lyricTracks.find(s => !translated(s))
      if (!primary) return {}
      const original = await read(primary)
      if (!original) return {}
      const secondary = lyricTracks.find(s => translated(s) && s.subtitle_url !== primary.subtitle_url)
      if (secondary) {
        try {
          const translation = await read(secondary)
          if (translation) return { lrc: original, translation }
        } catch (e) { if (code(e) !== 'network') throw e }
      }
      return { lrc: original }
    }
  }
}
