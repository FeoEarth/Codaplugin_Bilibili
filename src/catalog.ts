import type { Album, Artist, Capabilities, Page, Playlist, Song } from '../sdk/coda'
import { Client, code, list, numberId, SUGGEST, type Row } from './client'
import type { LyricLookups } from './lyrics'
import { verifyCommand } from './verification'
import { favoriteContents } from './favorites'
import { creditKey } from './metadata'
import { bv, identity, image, importVideo, mapLimited, parts, songs, text, track, view } from './tracks'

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
  const count = row.pages?.length ? new Set(list(row.pages).map(p => numberId(p.cid)).filter(Boolean)).size : Number(row.videos)
  if (count > 1 && bv(row.bvid)) items.push({
    id: 'parts:' + row.bvid, title: text(row.title), trackCount: count, coverUrl: image(row.pic), releaseType: '多 P'
  })
  if (numberId(row.ugc_season?.id)) {
    const album = collection(row.ugc_season, 'season', mid)
    const episodes = seasonEpisodes(row.ugc_season, row.ugc_season.ep_count)
    album.trackCount = episodes?.length ?? row.ugc_season.ep_count
    items.push(album)
  }
  return items
}

function seasonEpisodes(group: Row, total: unknown) {
  const episodes = list(group.sections).flatMap(s => list(s.episodes))
  if (episodes.length !== Number(total) || !episodes.every(e => bv(e.bvid) && numberId(e.cid))) return
  return [...new Map(episodes.map(e => [e.bvid + ':' + e.cid, e])).values()]
}

function albumTracks(album: Album, songs: Song[]) {
  return { album: { ...album, trackCount: songs.length }, songs }
}

export async function collectionDetail(api: Client, album: Album, favorite?: 'collection'): Promise<{ album: Album; songs: Song[] }> {
  const [kind, mid, id] = album.id.split(':')
  if (kind === 'parts' && bv(mid)) {
    const row = await view(api, mid, { favorite })
    const tracks = parts(row)
    return albumTracks(collections(row).find(item => item.id === album.id) || album,
      [...new Map(tracks.map(song => [song.id, song])).values()])
  }
  if (!['season', 'series'].includes(kind) || !numberId(mid) || !numberId(id))
    api.fail('not-found', '无效的合集或系列')
  const season = kind === 'season'
  const rows: Row[] = []
  let detail = album
  for (let p = 1; ; p++) {
    const page = season
      ? await api.get('polymer/web-space/seasons_archives_list',
        { mid, season_id: id, page_num: p, page_size: 30, sort_reverse: false }, { sign: true, favorite })
      : await api.get('series/archives', { mid, series_id: id, pn: p, ps: 30, only_normal: true, sort: 'asc' }, { sign: true, favorite })
    const items = list(page.archives)
    if (!items.length) break
    if (p === 1 && season) {
      if (page.meta) detail = { ...album, ...collection(page.meta, 'season', mid) }
      // The view response often includes every episode with a CID.
      const first = await view(api, items[0].bvid, { favorite })
      const group = first.ugc_season
      if (String(group?.id) === id) {
        const episodes = seasonEpisodes(group, page.page?.total)
        if (episodes) return albumTracks(detail, episodes.map(e => trackEpisode(e, first.owner, detail)))
      }
    }
    rows.push(...items)
    if (rows.length >= (page.page?.total ?? page.meta?.total ?? Infinity) || items.length < 30) break
    if (p >= 50) api.fail('unavailable', '合集过大，请分批导入')
  }
  const tracks = await songs(api, rows, { favorite })
  return albumTracks(detail, tracks.map(s => ({ ...s, album: { id: detail.id, name: detail.title } })))
}

function trackEpisode(e: Row, owner: Row, album: Album) {
  const row = { ...e.arc, owner: e.arc?.author || owner, bvid: e.bvid, cid: e.cid, aid: e.aid,
    title: e.title || e.arc?.title, pages: e.pages, videos: e.pages?.length || 1 }
  const song = parts(row).find(s => s.data?.cid === String(e.cid)) || parts({ ...row, pages: [] })[0]
  return { ...song, album: { id: album.id, name: album.title } }
}

const direct = /(?:^|\s)(?:BV[\da-z]{10}\b|av[1-9]\d*\b|fid[:：]|(?:https?:\/\/)?(?:b23\.tv|bili2233\.cn|(?:www\.|m\.)?bilibili\.com)\/)/i
const favorite = /(?:favlist\?[^#\s]*fid=|^fid[:：])([1-9]\d*)/i
const normalize = (s: string) => s.trim().replace(/\s+/g, ' ')

// A search hit normally has an AV and a BV, but no CID. The same 20 cards
// serve all result tabs. Never bind another video's first part to this BV.
export async function videoCards(api: Client, hits: Row[]) {
  const keys = hits.filter(r => bv(r.bvid) && numberId(r.aid) && !numberId(r.cid)).map(r => 'av' + r.aid)
  if (!keys.length) return hits
  const cards = await api.get('article/cards', { ids: [...new Set(keys)].join(',') }, { ttl: 300000 })
  return hits.map(row => {
    const card = cards['av' + row.aid]
    if (!card || card.bvid !== row.bvid || numberId(card.aid) !== numberId(row.aid) || !numberId(card.cid))
      return row
    return { ...row, ...card }
  })
}

const searchPath = 'web-interface/search/type'
function searchParams(keyword: string, page = 1, user = false, all = false) {
  return { keyword, page, page_size: 20, search_type: user ? 'bili_user' : 'video', ...(!user && !all ? { tids: 3 } : {}) }
}

export function search(api: Client, lookups?: LyricLookups): NonNullable<Capabilities['search@1']> {
  let suggestion = 0
  async function find(input: string, limit: number, offset: number, kind: 'video' | 'album' | 'artist' = 'video') {
    const user = kind === 'artist'
    const all = /^(?:全站|all)[:：]/i.test(input)
    const keyword = input.replace(/^(?:音乐|全站|music|all)[:：]\s*/i, '')
    const size = 20, page = Math.floor(offset / size) + 1
    if (!keyword || limit <= 0) return { rows: [], total: 0, hasMore: false, known: undefined }
    const data = await api.get(searchPath, searchParams(keyword, page, user, all), { ttl: 300000, search: input })
    const start = offset % size
    const hits = list(data.result).slice(0, size)
    const full = user ? hits : await videoCards(api, hits)
    // Use unambiguous credits on the full page to disambiguate a matching
    // "title-artist" pair, independent of the host's requested window.
    const known = new Set<string>()
    if (kind === 'video') for (const row of full) {
      if (!/[《「]/.test(row.title) || row.videos !== 1) continue
      const song = track(row)
      const singer = song.data?.singer
      if (typeof singer === 'string' && singer && !song.data?.anthology) known.add(creditKey(song.title, singer))
    }
    const rows = full.slice(start, start + limit)
    const total = Number(data.numResults) || 0
    return { rows, total, hasMore: rows.length > 0 && offset + rows.length < total, known }
  }
  async function albums(input: string, limit: number, offset: number) {
    suggestion++
    const keyword = normalize(input)
    if (!keyword || keyword === verifyCommand || favorite.test(keyword) || !limit) return slice([], 0, 0)
    const imported = await importVideo(api, keyword)
    if (imported) return slice(collections(imported.row), offset, limit)
    const { rows, hasMore } = await find(keyword, limit, offset, 'album')
    const seen = new Set<string>()
    const groups = await mapLimited(rows, async row => {
      const season = numberId(row.season_id)
      if (!season || seen.has(season)) return collections(row)
      seen.add(season)
      try { return collections(await view(api, row.bvid)) }
      catch (e) { if (code(e) === 'not-found') return collections(row); throw e }
    }, 2)
    return { items: [...new Map(groups.flat().map(a => [a.id, a])).values()].slice(0, limit), hasMore }
  }
  return {
    async searchSongs(input, limit, offset) {
      api.check()
      let keyword = normalize(input)
      if (!keyword || !limit || favorite.test(keyword)) return slice([], 0, 0)
      const recent = keyword !== verifyCommand && !direct.test(keyword) && !/^(?:音乐|全站|music|all)[:：]/i.test(keyword)
        ? lookups?.take(keyword, limit, offset) : undefined
      // Background matching must not cancel the user's pending suggestions.
      // Real cached or in-flight catalogue results take precedence.
      if (!recent) suggestion++
      else if (!api.hasCached(searchPath, searchParams(keyword))) return slice([recent], offset, limit)
      if (keyword === verifyCommand) {
        if (offset) return slice([], 0, 0)
        keyword = await api.verification.open()
      } else {
        const imported = await importVideo(api, keyword)
        if (imported) return slice(imported.items, offset, limit)
      }
      const { rows, known, ...page } = await find(keyword, limit, offset)
      return { ...page, items: await songs(api, rows, { search: true, known }) }
    },
    async searchArtists(input, limit, offset) {
      suggestion++
      const term = normalize(input)
      if (term === verifyCommand || direct.test(term) || favorite.test(term)) return slice([], 0, 0)
      const { rows, total, hasMore } = await find(term, limit, offset, 'artist')
      return { total, hasMore, items: rows.map(artist).filter(a => a.id && a.name) }
    },
    searchAlbums: albums,
    async searchPlaylists(input, limit, offset) {
      const fav = favorite.exec(input.trim())
      if (fav) {
        if (offset || limit <= 0) return { items: [], total: 1, hasMore: false }
        const { info, coverUrl, songs } = await favoriteContents(api, fav[1])
        return slice([{ id: 'fav:' + fav[1], title: text(info.title), coverUrl,
          trackCount: songs.length, creatorName: text(info.upper?.name) }], offset, limit)
      }
      const result = await albums(input, limit, offset)
      return { ...result, items: result.items.map(a => ({ ...a, isOwned: false })) }
    },
    async suggestions(input, limit) {
      const ticket = ++suggestion
      const keyword = normalize(input)
      if (!keyword || !limit || direct.test(keyword) || favorite.test(keyword)) return []
      if (api.verification.pending) return [verifyCommand]
      if (keyword === verifyCommand) return []
      await new Promise(resolve => setTimeout(resolve, 320))
      if (ticket !== suggestion || api.verification.pending) return []
      const data = await api.get(SUGGEST, { term: keyword, main_ver: 'v1', func: 'suggest', suggest_type: 'accurate', sub_type: 'tag' },
        { ttl: 300000 })
      if (ticket !== suggestion) return []
      return list(data.tag).map(t => text(t.value || t.term)).filter(Boolean).slice(0, limit)
    }
  }
}

export function catalog(api: Client, playlistDetail: (p: Playlist) => Promise<{ playlist: Playlist; songs: Song[] }>,
  playlistCover: (p: Playlist) => Promise<string | null>): Capabilities {
  function validMid(a: Artist) {
    return numberId(a.id) || api.fail('not-found', '请在歌手搜索中选择 UP 主')
  }
  async function tracks(a: Artist, limit: number, offset: number) {
    const mid = validMid(a), start = offset % 30
    const data = await api.get('space/wbi/arc/search',
      { mid, pn: 1 + Math.floor(offset / 30), ps: 30, order: 'pubdate' }, { sign: true })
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
      getPlaylistDetail: playlistDetail, getPlaylistCover: playlistCover,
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
