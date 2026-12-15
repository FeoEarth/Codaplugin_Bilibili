import type { Album, Artist, Capabilities, Page, Playlist, Song } from '../sdk/coda'
import { Client, code, list, numberId, SUGGEST, type Row } from './client'
import { bv, identity, image, importVideo, mapLimited, parts, songs, text, view } from './tracks'

export function slice<T>(rows: T[], offset: number, limit: number): Page<T> {
  const items = rows.slice(offset, offset + limit)
  return { items, total: rows.length, hasMore: offset + items.length < rows.length }
}
function artist(row: Row): Artist {
  return {
    id: numberId(row.mid), name: text(row.uname || row.name), description: text(row.usign || row.sign),
    coverUrl: image(row.upic || row.face), songCount: row.videos
  }
}
function collection(meta: Row, kind: 'season' | 'series', mid: string): Album {
  const id = numberId(meta[kind + '_id'] || meta.id)
  return {
    id: kind + ':' + mid + ':' + id, title: text(meta.name || meta.title),
    releaseType: kind === 'season' ? '合集' : '系列', trackCount: meta.total,
    description: text(meta.description), coverUrl: image(meta.cover)
  }
}
function collections(row: Row): Album[] {
  const mid = numberId(row.owner?.mid)
  const items: Album[] = []
  if (row.pages?.length > 1) items.push({
    id: 'parts:' + row.bvid, title: text(row.title), trackCount: row.pages.length, coverUrl: image(row.pic), releaseType: '多 P'
  })
  if (numberId(row.ugc_season?.id)) {
    const album = collection(row.ugc_season, 'season', mid)
    album.trackCount = row.ugc_season.ep_count
    items.push(album)
  }
  return items
}

export async function collectionDetail(api: Client, album: Album): Promise<{ album: Album; songs: Song[] }> {
  const [kind, mid, id] = album.id.split(':')
  if (kind === 'parts' && bv(mid)) {
    const row = await view(api, mid)
    return { album: collections(row)[0] || album, songs: parts(row) }
  }
  if (!['season', 'series'].includes(kind) || !numberId(mid) || !numberId(id))
    api.fail('not-found', '无效的合集或系列')
  const season = kind === 'season'
  const rows: Row[] = []
  let detail = album
  for (let p = 1; ; p++) {
    const page = season
      ? await api.get('polymer/web-space/seasons_archives_list',
        { mid, season_id: id, page_num: p, page_size: 30, sort_reverse: false }, { sign: true })
      : await api.get('series/archives', { mid, series_id: id, pn: p, ps: 30, only_normal: true, sort: 'asc' }, { sign: true })
    const items = list(page.archives)
    if (!items.length) break
    if (p === 1 && season) {
      if (page.meta) detail = { ...album, ...collection(page.meta, 'season', mid) }
      // The view response often includes every episode with a CID.
      const first = await view(api, items[0].bvid)
      const group = first.ugc_season
      if (String(group?.id) === id) {
        const episodes = list(group.sections).flatMap(s => list(s.episodes))
        if (episodes.length === Number(page.page?.total) && episodes.every(e => bv(e.bvid) && numberId(e.cid))) {
          return { album: detail, songs: episodes.map(e => trackEpisode(e, first.owner, detail)) }
        }
      }
    }
    rows.push(...items)
    if (rows.length >= (page.page?.total ?? page.meta?.total ?? Infinity) || items.length < 30) break
    if (p >= 50) api.fail('unavailable', '合集过大，请分批导入')
  }
  const tracks = await songs(api, rows)
  return { album: detail, songs: tracks.map(s => ({ ...s, album: { id: detail.id, name: detail.title } })) }
}

function trackEpisode(e: Row, owner: Row, album: Album) {
  const row = { ...e.arc, owner: e.arc?.author || owner, bvid: e.bvid, cid: e.cid, aid: e.aid,
    title: e.title || e.arc?.title, pages: e.pages, videos: e.pages?.length || 1 }
  const song = parts(row).find(s => s.data?.cid === String(e.cid)) || parts({ ...row, pages: [] })[0]
  return { ...song, album: { id: album.id, name: album.title } }
}

export function search(api: Client): NonNullable<Capabilities['search@1']> {
  let suggestion = 0
  async function find(input: string, limit: number, offset: number, user = false) {
    const all = /^(?:全站|all)[:：]/i.test(input)
    const keyword = input.replace(/^(?:音乐|全站|music|all)[:：]\s*/i, '').trim()
    const size = 20, page = Math.floor(offset / size) + 1
    const data = await api.get('web-interface/search/type', {
      keyword, page, page_size: size, search_type: user ? 'bili_user' : 'video',
      ...(!user && !all ? { tids: 3 } : {})
    })
    const start = offset % size
    const rows = list(data.result).slice(start, start + limit)
    const total = Number(data.numResults) || 0
    return { rows, total, hasMore: rows.length > 0 && offset + rows.length < total }
  }
  async function albums(keyword: string, limit: number, offset: number) {
    const imported = await importVideo(api, keyword)
    if (imported) return slice(collections(imported.row), offset, limit)
    const { rows, hasMore } = await find(keyword, limit, offset)
    const groups = await mapLimited(rows, async row => {
      try { return collections(await view(api, row.bvid)) }
      catch (e) { if (code(e) === 'not-found') return []; throw e }
    })
    return { items: [...new Map(groups.flat().map(a => [a.id, a])).values()].slice(0, limit), hasMore }
  }
  return {
    async searchSongs(input, limit, offset) {
      const keyword = input.trim()
      if (!keyword || !limit) return { items: [], hasMore: false }
      const imported = await importVideo(api, keyword)
      if (imported) return slice(imported.items, offset, limit)
      const { rows, ...page } = await find(keyword, limit, offset)
      return { ...page, items: await songs(api, rows) }
    },
    async searchArtists(keyword, limit, offset) {
      const { rows, ...page } = await find(keyword, limit, offset, true)
      return { ...page, items: rows.map(artist).filter(a => a.id && a.name) }
    },
    searchAlbums: albums,
    async searchPlaylists(input, limit, offset) {
      const fav = /(?:favlist\?[^#\s]*fid=|^fid[:：])([1-9]\d*)/i.exec(input)
      if (fav) {
        const { info } = await api.get('v3/fav/resource/list', { media_id: fav[1], pn: 1, ps: 20, platform: 'web' })
        if (!info) return { items: [] }
        return slice([{ id: 'fav:' + fav[1], title: text(info.title), coverUrl: image(info.cover),
          trackCount: info.media_count, creatorName: text(info.upper?.name) }], offset, limit)
      }
      const result = await albums(input, limit, offset)
      return { ...result, items: result.items.map(a => ({ ...a, isOwned: false })) }
    },
    async suggestions(keyword, limit) {
      const ticket = ++suggestion
      if (!keyword.trim()) return []
      await new Promise(resolve => setTimeout(resolve, 130))
      if (ticket !== suggestion) return []
      const data = await api.get(SUGGEST, { term: keyword, main_ver: 'v1', func: 'suggest', suggest_type: 'accurate', sub_type: 'tag' })
      if (ticket !== suggestion) return []
      return list(data.tag).map(t => text(t.value || t.term)).filter(Boolean).slice(0, limit)
    }
  }
}

export function catalog(api: Client, playlistDetail: (p: Playlist) => Promise<{ playlist: Playlist; songs: Song[] }>): Capabilities {
  function validMid(a: Artist) {
    return numberId(a.id) || api.fail('not-found', '请在歌手搜索中选择 UP 主')
  }
  async function tracks(a: Artist, limit: number, offset: number) {
    const mid = validMid(a), start = offset % 30
    let data: Row
    try {
      data = await api.get('space/wbi/arc/search', { mid, pn: 1 + Math.floor(offset / 30), ps: 30, order: 'pubdate' }, { sign: true })
    } catch (e) {
      // If the full archive asks for verification, show only the preview
      // published on this UP's public search card. Never retry the challenge.
      if (code(e) !== 'rate-limited' || !a.name || offset >= 30) throw e
      const keyword = a.name.replace(/^UP主 · /, '')
      const preview = await api.get('web-interface/search/type', { keyword, page: 1, page_size: 20, search_type: 'bili_user' })
      const profile = list(preview.result).find(r => numberId(r.mid) === mid)
      if (!profile) throw e
      const page = slice(list(profile.res), offset, limit)
      return { items: await songs(api, page.items), hasMore: page.hasMore, name: text(profile.uname) }
    }
    const rows = list(data.list?.vlist).slice(start, start + limit)
    return { items: await songs(api, rows), hasMore: rows.length > 0 && offset + rows.length < data.page?.count, name: text(rows[0]?.author) || a.name }
  }
  return {
    'songs@1': {
      async getSongs(input) {
        const rows = await mapLimited(input, async song => {
          try {
            const { bvid, cid } = identity(api, song)
            return parts(await view(api, bvid)).filter(s => s.data?.cid === cid)
          } catch (e) { if (code(e) === 'not-found') return []; throw e }
        })
        return rows.flat()
      }
    },
    'catalog@1': {
      getPlaylistDetail: playlistDetail,
      getAlbumDetail: album => collectionDetail(api, album),
      getArtistTracks: tracks,
      async getArtistDetail(a) {
        const mid = validMid(a)
        const { card } = await api.get('web-interface/card', { mid })
        const profile = numberId(card?.mid) === mid ? artist(card) : a
        const page = await tracks(profile, 12, 0)
        return { artist: profile, songs: page.items }
      },
      async getArtistAlbums(a, limit, offset) {
        const mid = validMid(a)
        const data = await api.get('polymer/web-space/seasons_series_list',
          { mid, page_num: 1 + Math.floor(offset / 20), page_size: 20 }, { sign: true })
        const groups = data.items_lists
        const items = (['season', 'series'] as const).flatMap(kind =>
          list(groups?.[kind === 'season' ? 'seasons_list' : 'series_list']).map(r => collection(r.meta || r, kind, mid)))
          .slice(offset % 20, offset % 20 + limit)
        return { items, total: groups?.page?.total, hasMore: items.length > 0 && offset + items.length < groups?.page?.total }
      },
      async getSimilarSongs(song, limit) {
        const { bvid } = identity(api, song)
        const rows = list(await api.get('web-interface/archive/related', { bvid }))
        const music = rows.filter(r => r.bvid !== bvid && (r.pid_v2 === 1003 || r.tid_v2 === 1003 || r.pid_name_v2 === '音乐' ||
          [28,29,30,31,59,130,193,243,244,265,266,267].includes(Number(r.tid))))
        return songs(api, music.slice(0, limit))
      }
    }
  }
}
