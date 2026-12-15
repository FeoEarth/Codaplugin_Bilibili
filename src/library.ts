import type { Capabilities, Playlist, Song } from '../sdk/coda'
import { Client, code, list, numberId, type Row } from './client'
import { aidOf, image, mapLimited, songs, text } from './tracks'
import { favoriteCover, favoritePage, favorites as options } from './favorites'
import { collectionDetail } from './catalog'

function folder(row: Row, owned: boolean): Playlist {
  const mid = numberId(row.mid || row.upper?.mid)
  const season = row.type === 21 && mid
  return {
    id: season ? 'season:' + mid + ':' + row.id : 'fav:' + row.id,
    title: text(row.title), ownerId: mid, trackCount: row.media_count,
    coverUrl: image(row.cover), creatorName: text(row.upper?.name), creatorAvatarUrl: image(row.upper?.face),
    description: text(row.intro), isOwned: owned, isSubscribed: !owned,
    isLiked: owned && Number.isInteger(row.attr) && (row.attr & 2) === 0
  }
}

async function pages(read: (p: number) => Promise<Row>, key: string) {
  const rows: Row[] = []
  for (let p = 1; ; p++) {
    const result = await read(p)
    const items = list(result[key])
    rows.push(...items)
    if (!result.has_more) return rows
    if (!items.length || p >= 100) throw new Error('收藏夹未能完整读取')
  }
}

export function library(api: Client, chart: (id: string) => Promise<Song[]>) {
  async function own() {
    const { userid } = api.requireLogin()
    const data = await api.get('v3/fav/folder/created/list-all', { up_mid: userid }, options)
    return list(data.list).filter(r => numberId(r.id) && String(r.mid) === userid)
  }
  async function playlistCover(playlist: Playlist): Promise<string | null> {
    const cover = image(playlist.coverUrl)
    if (cover) return cover
    if (playlist.id.startsWith('fav:')) {
      const { info, medias } = await favoritePage(api, playlist.id.slice(4))
      return favoriteCover(info, medias) || null
    }
    const detail = await playlistDetail(playlist)
    return detail.playlist.coverUrl || detail.songs.find(song => song.coverUrl)?.coverUrl || null
  }

  async function withCovers(created: Row[], saved: Row[], userid: string) {
    // list-all includes private folders and the default-folder flags, but
    // routinely omits cover. Join the richer paginated index by owner and ID.
    const missing = created.filter(r => r.media_count > 0 && !image(r.cover))
    const covers = new Map<string, string>()
    if (missing.length) {
      try {
        const rows = await pages(pn => api.get('v3/fav/folder/created/list',
          { up_mid: userid, pn, ps: 20, platform: 'web' }, options), 'list')
        for (const row of rows) {
          const cover = image(row.cover)
          if (cover && String(row.mid) === userid) covers.set(String(row.id), cover)
        }
      } catch (e) {
        api.check()
        if (code(e) === 'auth-required' || code(e) === 'cancelled') throw e
      }
    }
    const result = [...created.map(row => folder(row, true)), ...saved.filter(r => numberId(r.id)).map(r => folder(r, false))]
    for (const p of result) if (p.isOwned && !p.coverUrl) p.coverUrl = covers.get(p.id.slice(4))
    // Fill only the first visible gaps. The SDK requests further covers on demand.
    const gaps = result.filter(p => !p.coverUrl && p.id.startsWith('fav:') && p.trackCount).slice(0, 4)
    await mapLimited(gaps, async p => {
      try { p.coverUrl = await playlistCover(p) || undefined }
      catch (e) {
        api.check()
        if (code(e) === 'auth-required' || code(e) === 'cancelled') throw e
      }
    }, 2)
    return result
  }

  async function mine(id?: string) {
    const match = (await own()).find(r => id == null ? folder(r, true).isLiked : 'fav:' + r.id === id)
    return match || api.fail('not-found', '未找到当前账号的收藏夹')
  }
  async function playlistDetail(playlist: Playlist) {
    if (playlist.id.startsWith('chart:')) {
      const items = await chart(playlist.id)
      const coverUrl = image(playlist.coverUrl) || items.find(s => s.coverUrl)?.coverUrl
      return { playlist: { ...playlist, coverUrl, trackCount: items.length }, songs: items }
    }
    if (!playlist.id.startsWith('fav:')) {
      const result = await collectionDetail(api, playlist)
      return { playlist: { ...playlist, ...result.album, isOwned: false }, songs: result.songs }
    }
    const media_id = playlist.id.slice(4)
    let info: Row | undefined
    const rows = await pages(async pn => {
      const data = await favoritePage(api, media_id, pn)
      info ??= data.info
      return data
    }, 'medias')
    const owned = !!api.session && String(info?.mid) === api.session.userid
    const detail = folder(info!, owned)
    detail.coverUrl = favoriteCover(info!, rows) || image(playlist.coverUrl)
    detail.isSubscribed = !owned && !!(info?.fav_state || playlist.isSubscribed)
    const videos = rows.filter(r => !r.attr && (r.type === 2 || r.type === 12)).map(r => ({ ...r, bvid: r.bvid || r.bv_id }))
    const items = await songs(api, videos, true)
    detail.coverUrl ??= items.find(s => s.coverUrl)?.coverUrl
    return { playlist: { ...detail, trackCount: items.length }, songs: items, isOwned: owned,
      isLiked: detail.isLiked, isSubscribed: detail.isSubscribed }
  }

  const library: NonNullable<Capabilities['library@1']> = {
    playlistSectionTitle: '收藏夹',
    async getUserPlaylists() {
      const { userid } = api.requireLogin()
      const [created, saved] = await Promise.all([own(), pages(pn => api.get('v3/fav/folder/collected/list',
        { up_mid: userid, pn, ps: 20, platform: 'web' }, options), 'list')])
      return withCovers(created, saved, userid)
    },
    async getLikedSongs() { return (await playlistDetail(folder(await mine(), true))).songs }
  }

  async function mutate(path: string, fields: Record<string, string>) {
    try { return await api.post('v3/fav/' + path, fields) }
    finally { api.invalidate('fav') }
  }
  async function update(row: Row, tracks: Song[], adding: boolean) {
    // Bilibili stores a video, not a CID. A multi-P batch must mutate it once.
    const aids = new Set<string>()
    for (const song of tracks) {
      const rid = await aidOf(api, song)
      if (aids.has(rid)) continue
      aids.add(rid)
      await mutate('resource/deal', { rid, type: '2', add_media_ids: adding ? String(row.id) : '',
        del_media_ids: adding ? '' : String(row.id) })
    }
  }
  const mutations: NonNullable<Capabilities['mutations@1']> = {
    async likeSong(song, liked) { await update(await mine(), [song], liked) },
    async updatePlaylistTracks(playlist, tracks, adding) { await update(await mine(playlist.id), tracks, adding) },
    async createPlaylist(name, isPrivate) {
      const result = await mutate('folder/add', { title: name.trim(), privacy: isPrivate ? '1' : '0', intro: '' })
      if (!numberId(result.id)) api.fail('unavailable', '未收到收藏夹编号，请刷新列表')
      return folder(result, true)
    },
    async renamePlaylist(p, name) {
      const row = await mine(p.id)
      if (folder(row, true).isLiked) api.fail('unsupported', '默认收藏夹不能改名')
      const media_id = String(row.id)
      const { info } = await favoritePage(api, media_id)
      if (!info || !Number.isInteger(info.attr)) api.fail('unavailable', '无法确认收藏夹隐私设置')
      const saved = await mutate('folder/edit', { media_id, title: name.trim(), intro: info.intro || '',
        cover: info.cover || '', privacy: String(info.attr & 1) })
      return text(saved.title) || name.trim()
    },
    async deletePlaylist(p) {
      const row = await mine(p.id)
      if (folder(row, true).isLiked || !Number.isInteger(row.attr)) api.fail('unsupported', '不能删除默认收藏夹')
      await mutate('folder/del', { media_ids: String(row.id) })
    }
  }
  return { library, mutations, playlistDetail, playlistCover }
}
