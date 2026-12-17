import type { Song } from '../sdk/coda'
import { Client, code, list, numberId, type Row } from './client'
import { details, diagnosticText, type Diagnostics } from './access'
import { bv, image, songs, track } from './tracks'

export const favorites = { group: 'fav', ttl: 30000 }

export function incomplete(api: Client, diagnostics: Diagnostics): never {
  const reason = diagnostics.stage === 'contents' ? 'B站未返回完整的收藏夹内容' : 'B站未返回完整的收藏夹列表'
  throw api.coda.sources.error('invalid-response',
    reason + '，请稍后刷新' + diagnosticText(diagnostics), details(diagnostics))
}

export async function favoritePage(api: Client, id: string, pn = 1) {
  const media_id = numberId(id)
  if (!media_id) api.fail('not-found', '收藏夹编号无效')
  const data = await api.get('v3/fav/resource/list', { media_id, pn, ps: 20, platform: 'web' }, { ...favorites, favorite: 'contents' })
  const { info, medias, has_more, diagnostics } = data
  if (!numberId(info?.id)) incomplete(api, diagnostics)
  if (String(info.id) !== media_id) api.fail('not-found', '收藏夹不存在或无权访问')
  const rows = list(medias)
  if (medias != null && (!Array.isArray(medias) || rows.length !== medias.length)) incomplete(api, diagnostics)
  // Expired videos may lack a BV. A malformed active row must not silently
  // turn a populated folder into an empty or truncated list.
  if (rows.some(r => (!r.attr && !Number.isInteger(r.type)) || (available(r) && !bv(r.bvid || r.bv_id))))
    incomplete(api, diagnostics)
  // Bilibili can omit medias on an empty folder. An empty later page, even
  // with a zero count, cannot confirm the preceding page's has_more flag.
  let missingCount = 0
  if (!rows.length) {
    if (pn !== 1) incomplete(api, diagnostics)
    if (info.media_count === 0 || info.media_count === '0') {
      if (has_more) incomplete(api, diagnostics)
    } else {
      missingCount = Number(numberId(info.media_count))
      if (!Number.isSafeInteger(missingCount) || !missingCount) incomplete(api, diagnostics)
    }
  }
  return { info, medias: rows, has_more, missingCount, diagnostics }
}

function available(row: Row) {
  return !row.attr && (row.type === 2 || row.type === 12)
}

// Preserve the user's custom cover. Some folders only expose a thumbnail
// on their first available video. Do not use an expired item's placeholder.
export function favoriteCover(info: Row, media?: unknown): string | undefined {
  const custom = image(info.cover)
  if (custom) return custom
  for (const row of list(media)) {
    if (!available(row)) continue
    const cover = image(row.cover) || image(row.pic)
    if (cover) return cover
  }
}

// The playback list includes all CIDs in batches of 100 videos. Its attr
// describes the archive, unlike the availability flag on a v3 favorite.
async function playbackList(api: Client, id: string, first: Row[], missingCount: number) {
  const recovered = missingCount ? new Set<string>() : undefined
  const items = new Map<string, Song>()
  const cursors = new Set<string>()
  let oid = '0', otype = 2
  for (;;) {
    const data = await api.get('v2/medialist/resource/list', {
      type: 3, biz_id: id, ps: 100, oid, otype, with_current: false, direction: false, desc: true, sort_field: 1
    }, { ...favorites, ttl: 0, favorite: 'playback' })
    // The last cursor can legitimately return media_list: null and has_more: false.
    if (typeof data.has_more !== 'boolean' || !('media_list' in data) ||
        (data.media_list != null && !Array.isArray(data.media_list))) return
    const rows = list(data.media_list)
    if (rows.length !== (data.media_list?.length ?? 0)) return
    for (const row of rows) {
      if (!Number.isInteger(row.type)) return
      if (row.type !== 2 && row.type !== 12) continue
      const bvid = bv(row.bv_id || row.bvid)
      if (!bvid) return
      const pages = list(row.pages)
      if (!pages.length || pages.length !== Number(row.page)) return
      if (recovered) {
        if (new Set(pages.map(p => numberId(p.id))).size !== pages.length) return
        recovered.add(bvid)
      }
      const video = { ...row, bvid, videos: pages.length, desc: row.intro }
      for (const part of pages) {
        const cid = numberId(part.id)
        if (!cid) return
        const key = bvid + ':' + cid
        if (!items.has(key)) items.set(key, track(video, { ...part, cid, part: part.title }))
      }
    }
    if (!data.has_more) break
    const last = rows[rows.length - 1]
    oid = numberId(last?.id)
    otype = last?.type
    const cursor = otype + ':' + oid
    if (!oid || !numberId(otype) || cursors.has(cursor) || cursors.size >= 100) return
    cursors.add(cursor)
  }
  // The v3 count is videos, not CIDs. With no first-page IDs to compare,
  // require every saved video to be accounted for before accepting v2.
  if (recovered && recovered.size !== missingCount) return
  // Do not replace an accessible folder with an empty or unrelated response.
  for (const row of first) {
    const cid = numberId(row.ugc?.first_cid || row.cid)
    if (cid && !items.has(row.bvid + ':' + cid)) return
  }
  if (items.size) return [...items.values()]
}

function videos(data: Row): Row[] {
  return list(data.medias).filter(available).map(r => ({ ...r, bvid: r.bvid || r.bv_id }))
}

// Cards and details must see the same snapshot, including skipped uploads,
// repeated references and multi-part videos. Writes invalidate the entire group.
export function favoriteContents(api: Client, id: string) {
  return api.memo('fav:contents:' + id, favorites.ttl, async () => {
    const first = await favoritePage(api, id)
    const rows = videos(first)
    let items: Song[] | undefined
    if (first.missingCount || first.has_more || rows.filter(r => r.page > 1).length > 1) {
      const read = async () => {
        try { return await playbackList(api, id, rows, first.missingCount) }
        catch (e) {
          api.check()
          if (code(e) !== 'not-found') throw e
        }
      }
      // A failed recovery is shared by the library, liked songs and detail.
      items = first.missingCount
        ? await api.memo('fav:recovery:' + id + ':' + first.missingCount, favorites.ttl, read, favorites.group)
        : await read()
    }
    if (!items) {
      if (first.missingCount) incomplete(api, first.diagnostics)
      let page = first
      for (let pn = 2; page.has_more; pn++) {
        if (pn > 100) incomplete(api, page.diagnostics)
        page = await favoritePage(api, id, pn)
        rows.push(...videos(page))
      }
      items = await songs(api, rows, { expand: true, favorite: 'video' })
    }
    api.check()
    const coverUrl = favoriteCover(first.info, first.medias) || items.find(s => s.coverUrl)?.coverUrl
    return { info: first.info, coverUrl, songs: items }
  }, favorites.group)
}
