import type { ForeignSong, Song } from '../sdk/coda'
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

const versions = [
  [/翻唱|翻弹|翻奏|\bcover\b/i, '翻唱'], [/现场|現場|演唱会|\blive\b/i, '现场'],
  [/混音|\bremix\b|变速|加速版|慢速版/i, '混音'], [/伴奏|纯音乐|\binstrumental\b/i, '伴奏'],
  [/串烧|歌单|合集|连播|首精选|\d+首|medley/i, '合集'], [/\bMV\b|音乐录影带/i, 'MV']
] as const

function credit(raw: string, parent: string, multi: boolean, duration: number) {
  const title = multi ? raw.replace(/^\s*\d{1,4}\s*[.、]\s+/, '') : raw
  const tags = versions.filter(([re, kind]) => re.test(title) || (multi && kind !== '合集' && re.test(parent)))
    .map(([, kind]) => kind)
  const anthology = tags.includes('合集') || duration > 1200
  let singer = '', name = title
  if (!anthology) {
    const explicit = /(?:演唱|翻唱|歌手|主唱|vocal|cover by)\s*[:：]\s*([^，,。\[\]【】|/]{1,40})/i.exec(title)
    const quoted = /^(?:【[^】]+】\s*)?([^【】《》|:：]{1,35}?)?\s*《([^》]+)》/.exec(title)
    const split = /^(.{1,45}?)\s+[-–—]\s+(.{1,80})$/.exec(title)
    if (explicit) singer = explicit[1]
    else if (!tags.includes('翻唱') && quoted?.[1] && !/[推荐精选听】]/.test(quoted[1])) singer = quoted[1]
    else if (split && !tags.includes('翻唱') && !/[【】《》]/.test(split[1])) {
      singer = split[1]; name = split[2]
    } else if (multi) {
      // A repeated artist in the anthology title disambiguates “song-artist”.
      const pair = /^([^-]+)-([^-]+)$/.exec(title)
      if (pair && !tags.includes('翻唱')) {
        const [, left, right] = pair.map(s => s.trim())
        if (left.length > 1 && parent.includes(left) && !parent.includes(right)) { singer = left; name = right }
        if (right.length > 1 && parent.includes(right) && !parent.includes(left)) { singer = right; name = left }
      }
    }
    if (singer && quoted && !tags.includes('翻唱') && !title.slice(quoted[0].length).trim()) name = quoted[2]
  }
  // Keep version evidence in host-visible fields as well as in private data.
  for (const [re, kind] of versions) if (tags.includes(kind) && !re.test(name)) name += '（' + kind + '）'
  return { name, singer: singer.trim(), tags, anthology }
}

export function track(row: Row, part?: Row): Song {
  const bvid = bv(row.bvid), cid = numberId(part?.cid || row.cid || row.ugc?.first_cid)
  const aid = numberId(row.aid || row.id)
  const owner = row.owner || row.upper || (typeof row.author === 'object' ? row.author : null)
  const mid = numberId(owner?.mid || row.mid)
  const uploader = text(owner?.name || row.author)
  const parent = text(row.title)
  const multi = Math.max(Number(row.videos || row.page || 0), row.pages?.length || 0) > 1
  const title = (multi && text(part?.part)) || parent || bvid
  const seconds = Number(part?.duration ?? row.duration) || 0
  const { name, singer, tags, anthology } = credit(title, parent, multi, seconds)
  const season = row.ugc_season
  const album = multi ? { id: 'parts:' + bvid, name: parent }
    : numberId(season?.id) && mid ? { id: 'season:' + mid + ':' + season.id, name: text(season.title) } : undefined
  return {
    id: bvid + ':' + cid, title: name,
    artists: singer ? [{ name: singer }] : [{ name: uploader ? 'UP主 · ' + uploader : '哔哩哔哩投稿', id: mid || undefined }],
    album, durationMs: seconds ? Math.round(seconds * 1000) : undefined,
    coverUrl: image(part?.first_frame) || image(row.pic || row.cover),
    data: { bvid, cid, aid, mid, uploader, singer, versions: tags, anthology,
      videoTitle: parent, page: Number(part?.page || 1), part: text(part?.part), multi }
  }
}

export async function view(api: Client, id: string) {
  const bvid = bv(id), aid = numberId(id)
  if (!bvid && !aid) api.fail('not-found', '无效的视频编号')
  const row = await api.get('web-interface/view', bvid ? { bvid } : { aid }, { ttl: 600000 })
  if (!bv(row.bvid) || (bvid && bvid !== row.bvid) || (aid && aid !== String(row.aid)))
    api.fail('not-found', '视频已失效或无法访问')
  return row
}
export function parts(row: Row) {
  const pages = list(row.pages).filter(p => numberId(p.cid))
  return pages.length ? pages.map(p => track(row, p)) : numberId(row.cid) ? [track(row)] : []
}
export async function aidOf(api: Client, song: Song) {
  const { bvid, cid } = identity(api, song)
  const row = await view(api, bvid)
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
export async function songs(api: Client, rows: Row[], expand = false): Promise<Song[]> {
  const results = await mapLimited(rows.filter(r => bv(r.bvid)), async row => {
    const cid = numberId(row.cid || row.ugc?.first_cid)
    const multi = Number(row.videos || row.page || 1) > 1
    if (cid && !multi && (row.videos || row.page || row.duration <= 1200)) return [track(row)]
    try {
      const resolved = parts(await view(api, row.bvid))
      return expand ? resolved : resolved.slice(0, 1)
    } catch (e) {
      if (code(e) === 'not-found') return []
      throw e
    }
  })
  return [...new Map(results.flat().map(s => [s.id, s])).values()]
}

export async function importVideo(api: Client, input: string) {
  let raw = input.trim()
  const short = /(?:^|\s)(?:https?:\/\/)?(b23\.tv|bili2233\.cn)\/([\w-]{2,32})(?=[?\s#]|$)/i.exec(raw)
  if (short) {
    const res = await api.fetch('https://' + short[1].toLowerCase() + '/' + short[2], { redirect: 'manual', headers: web })
    raw = res.headers.get('location') || ''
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
