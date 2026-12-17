import type { ForeignSong, Song } from '../sdk/coda'
import { credit, performers } from './metadata'
import { Client, code, list, numberId, type Row, web } from './client'

export const bv = (v: unknown) => /^BV[0-9a-zA-Z]{10}$/.test(String(v)) ? String(v) : ''
export function text(value: unknown) {
  if (typeof value !== 'string') return ''
  return value.replace(/<\/?em\b[^>]*>/gi, '').replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g,
    s => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' })[s]!)
    .replace(/[\x00-\x1f]+/g, ' ').trim()
}
export function image(value: unknown): string | undefined {
  if (typeof value !== 'string') return
  const address = value.replace(/^(?:http:)?\/\//, 'https://')
  if (/^https:\/\/(?:[\w-]+\.)+(?:hdslb|biliimg|bilibili)\.com\/[^\s\\]+$/i.test(address)) return address
}
export function identity(api: Client, song: Song | ForeignSong) {
  const m = /^(BV[0-9A-Za-z]{10}):([1-9]\d{0,17})$/.exec(song.id || '')
  if (!m || 'source' in song && song.source !== 'bilibili') api.fail('not-found', '缺少有效的 BV 号和分 P 编号')
  const [, bvid, cid] = m
  if ((song.data?.bvid && song.data.bvid !== bvid) || (song.data?.cid && String(song.data.cid) !== cid))
    api.fail('not-found', '视频或分 P 信息不一致')
  return { bvid, cid }
}

export function track(row: Row, part?: Row, known?: Set<string>): Song {
  const bvid = bv(row.bvid), cid = numberId(part?.cid || row.cid || row.ugc?.first_cid)
  const aid = numberId(row.aid || row.id)
  const owner = row.owner || row.upper || (typeof row.author === 'object' ? row.author : null)
  const mid = numberId(owner?.mid || row.mid)
  const uploader = text(owner?.name || row.author)
  const parent = text(row.title)
  const multi = Math.max(Number(row.videos || row.page || 0), row.pages?.length || 0) > 1
  const title = (multi && text(part?.part)) || parent || bvid
  const seconds = Number(part?.duration ?? row.duration) || 0
  const desc = [row.desc, row.description, row.intro].find(v => typeof v === 'string' && v.length) || ''
  const staff = multi ? [] : list(row.staff).filter(p => /^(?:演唱|主唱|歌手|翻唱|vocals?)$/i.test(text(p.title)))
  const { name, singer, tags, anthology } = credit(title, {
    parent, multi, page: part?.page, duration: seconds, desc, known,
    vocals: staff.map(p => text(p.name)).filter(Boolean).join(' / '), cover: staff.some(p => text(p.title) === '翻唱')
  })
  const season = row.ugc_season
  const album = multi ? { id: 'parts:' + bvid, name: parent }
    : numberId(season?.id) && mid ? { id: 'season:' + mid + ':' + season.id, name: text(season.title) } : undefined
  return {
    id: bvid + ':' + cid, title: name,
    // The host uses every artist in its lyric query. Keep an uncredited
    // uploader in data even when the recording has no known singer.
    artists: performers(singer).map(name => name === uploader && mid ? { name, id: mid } : { name }),
    album, durationMs: seconds ? Math.round(seconds * 1000) : undefined,
    coverUrl: image(part?.first_frame) || image(row.pic || row.cover),
    data: { bvid, cid, aid, mid, uploader, singer, versions: tags, anthology,
      videoTitle: parent, page: Number(part?.page || 1), part: text(part?.part), multi }
  }
}

type Lookup = { search?: string; favorite?: 'video' | 'collection' }
export async function view(api: Client, id: string, { search, favorite }: Lookup = {}) {
  const bvid = bv(id), aid = numberId(id)
  if (!bvid && !aid) api.fail('not-found', '无效的视频编号')
  const row = await api.get('web-interface/view', bvid ? { bvid } : { aid }, { ttl: 600000, search, favorite })
  if (!bv(row.bvid) || (bvid && bvid !== row.bvid) || (aid && aid !== String(row.aid)))
    api.fail('not-found', '视频已失效或无法访问')
  return row
}
export function parts(row: Row) {
  const pages = list(row.pages).filter(p => numberId(p.cid))
  return pages.length ? pages.map(p => track(row, p)) : numberId(row.cid) ? [track(row)] : []
}
export async function aidOf(api: Client, song: Song, favorite?: 'video') {
  const { bvid, cid } = identity(api, song)
  const row = await view(api, bvid, { favorite })
  if (!parts(row).some(s => s.data?.cid === cid) || !numberId(row.aid))
    api.fail('not-found', '分 P 已失效')
  return String(row.aid)
}

export async function mapLimited<T, R>(items: T[], run: (v: T) => Promise<R>, count = 4): Promise<R[]> {
  const out: R[] = []
  let at = 0, stop = false
  await Promise.all(Array.from({ length: Math.min(items.length, count) }, async () => {
    while (at < items.length && !stop) {
      const i = at++
      try { out[i] = await run(items[i]) } catch (e) { stop = true; throw e }
    }
  }))
  return out
}

// Search cards often have only a BV. Never persist an unstable “P1” alias.
// Keep first-page duration separate from an anthology's aggregate duration.
export async function songs(api: Client, rows: Row[], options: Lookup & { expand?: boolean; known?: Set<string> } = {}): Promise<Song[]> {
  const { search, favorite, expand, known } = options
  // A partial card response must not turn into a burst of 20 lookups.
  let missing = 0
  const results = await mapLimited(rows.filter(r => bv(r.bvid)), async row => {
    const cid = numberId(row.cid || row.ugc?.first_cid)
    if (search && !cid && ++missing > 2) return []
    const multi = Number(row.videos || row.page || 1) > 1
    if (cid && !multi && (row.videos || row.page || row.duration <= 1200)) return [track(row, undefined, known)]
    try {
      const resolved = parts(await view(api, row.bvid, { search, favorite }))
      return expand ? resolved : resolved.slice(0, 1)
    } catch (e) {
      if (code(e) === 'not-found') return []
      throw e
    }
  }, search ? 2 : 4)
  return [...new Map(results.flat().map(s => [s.id, s])).values()]
}

export async function importVideo(api: Client, input: string) {
  let raw = input.trim()
  const short = /(?:^|\s)(?:https?:\/\/)?(b23\.tv|bili2233\.cn)\/([\w-]{2,32})(?=[?\s#]|$)/i.exec(raw)
  if (short) {
    const url = 'https://' + short[1].toLowerCase() + '/' + short[2]
    raw = await api.memo(url, 300000, async () => {
      const res = await api.fetch(url, { redirect: 'manual', headers: web })
      return res.headers.get('location') || ''
    })
    if (!/^https?:\/\/(?:(?:www|m)\.)?bilibili\.com\/video\//i.test(raw))
      api.fail('not-found', '短链接没有指向哔哩哔哩视频')
  }
  const ref = /(?:^|\s)(?:https?:\/\/(?:(?:www|m)\.)?bilibili\.com\/video\/)?(BV[\da-z]{10}|av[1-9]\d{0,17})(?=\b|$)([^\s]*)/i.exec(raw)
  if (!ref) return
  const id = ref[1].replace(/^bv/i, 'BV').replace(/^av/i, '')
  const p = /[?&]p=(\d+)/.exec(ref[2])?.[1] || (short ? /[?&]p=(\d+)/.exec(input)?.[1] : undefined)
  const row = await view(api, id)
  const all = parts(row)
  const items = p ? all.filter(s => s.data?.page === Number(p)) : all
  if (!items.length) api.fail('not-found', '未找到该分 P')
  return { row, items }
}
