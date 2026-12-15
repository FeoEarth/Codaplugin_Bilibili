import type { Capabilities } from '../sdk/coda'
import { Client, code, list, type Row, web } from './client'
import { identity, text, view } from './tracks'

function lrc(raw: unknown, duration: number) {
  if (typeof raw !== 'string') return
  const lines = raw.trim().split(/\r?\n/).filter(line => /^\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\]\s*\S/.test(line))
  const usable = lines.every(line => {
    const [, m, s] = /^\[(\d+):(\d+)/.exec(line)!
    return 60 * Number(m) + Number(s) <= duration + 2
  })
  if (usable && lines.length >= 3) return lines.join('\n')
}

function timed(rows: Row[], duration: number) {
  let previous = -1
  const lines: string[] = []
  for (const row of rows) {
    const words = text(row.content)
    const ms = Math.round(row.from * 1000)
    if (!words || !Number.isFinite(ms) || ms <= previous || ms > (duration + 2) * 1000) return
    previous = ms
    const pad = (v: number, digits = 2) => String(v).padStart(digits, '0')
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
      if (video.pages.length === 1 && /歌词|歌詞|\b(?:lyrics?|lrc)\b/i.test(video.desc)) {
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
      const label = /歌词|歌詞|\blyrics?\b/i
      const subtitle = list(data.subtitle?.subtitles).find(s =>
        Number(s.type || 0) === 0 && Number(s.ai_type || 0) === 0 && !/^ai-/i.test(s.lan) &&
        (label.test(s.lan_doc) || label.test(s.title)))
      if (!subtitle) return {}
      const content = await lyricFile(api, subtitle.subtitle_url)
      if (!content) return {}
      let rows: Row[]
      try { rows = list(JSON.parse(content)?.body) } catch { return {} }
      const lines = timed(rows, duration)
      return lines ? { lrc: lines } : {}
    }
  }
}
