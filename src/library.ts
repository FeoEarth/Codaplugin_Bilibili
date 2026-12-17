import type { Capabilities, Playlist, Song } from '../sdk/coda'
import { Client, code, list, numberId, type Row } from './client'
import { aidOf, image, mapLimited, text } from './tracks'
import { favoriteContents, favoriteCover, favoritePage, incomplete, favorites as options } from './favorites'
import { collectionDetail } from './catalog'

function folder(row: Row, owned: boolean): Playlist {
  const mid = numberId(row.mid || row.upper?.mid)
  const season = row.type === 21 && mid
  return {
    id: season ? 'season:' + mid + ':' + row.id : 'fav:' + row.id,
    title: text(row.title), ownerId: mid, trackCount: owned && (row.media_count === 0 || row.media_count === '0') ? 0 : undefined,
    coverUrl: image(row.cover), creatorName: text(row.upper?.name), creatorAvatarUrl: image(row.upper?.face),
    description: text(row.intro), isOwned: owned, isSubscribed: !owned,
    isLiked: owned && Number.isInteger(row.attr) && (row.attr & 2) === 0
  }
}

function folderRows(api: Client, data: Row, owner?: string) {
  // A missing or unusable index must never overwrite a saved library.
  const { list: raw, count, has_more, diagnostics } = data
  if (raw === null && !has_more && (count === 0 || count === '0')) return []
  if (!Array.isArray(raw) || (!raw.length && (has_more || Number(count) > 0))) incomplete(api, diagnostics)
  const rows = list(raw).filter(r => numberId(r.id) && (!owner || String(r.mid) === owner))
  if (raw.length && !rows.length) incomplete(api, diagnostics)
  return rows
}

async function pages(api: Client, read: (p: number) => Promise<Row>) {
  const rows: Row[] = []
  for (let p = 1; ; p++) {
    const result = await read(p)
    const items = folderRows(api, result)
    rows.push(...items)
    if (!result.has_more) return rows
    if (p >= 100) incomplete(api, result.diagnostics)
  }
}

export function library(api: Client, chart: (id: string) => Promise<Song[]>) {
  // Apple renders an omitted count as zero. Retain only card metadata
  // from this session's latest index, never a substitute list of songs.
  let lastCards = new Map<string, Pick<Playlist, 'trackCount' | 'coverUrl'>>()

  async function own() {
    const { userid } = api.requireLogin()
    const data = await api.get('v3/fav/folder/created/list-all', { up_mid: userid }, { ...options, favorite: 'created' })
    return folderRows(api, data, userid)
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

  // A missing page affects this card only. Authentication and access
  // failures still stop the batch, including the remaining cover requests.
  function optionalCardError(e: unknown) {
    api.check()
    if (!['network', 'not-found', 'unavailable', 'invalid-response'].includes(code(e) || '')) throw e
  }

  async function summaries(created: Row[], saved: Row[], userid: string) {
    // list-all includes private folders and the default-folder flags, but
    // routinely omits cover. Join the richer paginated index by owner and ID.
    const missing = created.filter(r => r.media_count > 0 && !image(r.cover))
    const covers = new Map<string, string>()
    if (missing.length) {
      try {
        const rows = await pages(api, pn => api.get('v3/fav/folder/created/list',
          { up_mid: userid, pn, ps: 20, platform: 'web' }, { ...options, favorite: 'covers' }))
        for (const row of rows) {
          const cover = image(row.cover)
          if (cover && String(row.mid) === userid) covers.set(String(row.id), cover)
        }
      } catch (e) { optionalCardError(e) }
    }
    const result = [...created.map(row => folder(row, true)), ...saved.map(r => folder(r, false))]
    for (const p of result) if (p.isOwned && !p.coverUrl) p.coverUrl = covers.get(p.id.slice(4))
    // media_count counts saved resources, not the tracks Coda displays.
    await mapLimited(result.filter(p => p.trackCount !== 0), async p => {
      try {
        const detail = await playlistDetail(p)
        p.trackCount = detail.songs.length
        p.coverUrl ??= detail.playlist.coverUrl
      } catch (e) {
        optionalCardError(e)
        if (code(e) !== 'not-found') {
          const previous = lastCards.get(p.id)
          p.trackCount = previous?.trackCount
          p.coverUrl ??= previous?.coverUrl
        }
      }
    }, 3)
    api.check()
    lastCards = new Map(result.map(({ id, trackCount, coverUrl }) => [id, { trackCount, coverUrl }]))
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
      const result = await collectionDetail(api, playlist, 'collection')
      return { playlist: { ...playlist, ...result.album, isOwned: false }, songs: result.songs }
    }
    const { info, coverUrl, songs: items } = await favoriteContents(api, playlist.id.slice(4))
    const owned = !!api.session && String(info.mid) === api.session.userid
    const detail = folder(info, owned)
    detail.coverUrl = coverUrl || image(playlist.coverUrl)
    detail.isSubscribed = !owned && !!(info.fav_state || playlist.isSubscribed)
    return { playlist: { ...detail, trackCount: items.length }, songs: items, isOwned: owned,
      isLiked: detail.isLiked, isSubscribed: detail.isSubscribed }
  }

  const library: NonNullable<Capabilities['library@1']> = {
    playlistSectionTitle: '收藏夹',
    async getUserPlaylists() {
      const { userid } = api.requireLogin()
      const created = await own()
      const saved = await pages(api, pn => api.get('v3/fav/folder/collected/list',
        { up_mid: userid, pn, ps: 20, platform: 'web' }, { ...options, favorite: 'collected' }))
      return summaries(created, saved, userid)
    },
    async getLikedSongs() { return (await playlistDetail(folder(await mine(), true))).songs }
  }

  const operations = { 'folder/add': 'create', 'folder/edit': 'rename', 'folder/del': 'delete', 'resource/deal': 'update' } as const
  async function mutate(path: keyof typeof operations, fields: Record<string, string>) {
    const result = await api.post('v3/fav/' + path, fields, operations[path])
    api.invalidate('fav')
    const changed = fields.add_media_ids || fields.del_media_ids || fields.media_ids || fields.media_id
    if (changed) lastCards.delete('fav:' + changed)
    return result
  }
  async function update(row: Row, tracks: Song[], adding: boolean) {
    // Bilibili stores a video, not a CID. A multi-P batch must mutate it once.
    const aids = new Set<string>()
    for (const song of tracks) {
      const rid = await aidOf(api, song, 'video')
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
      return { ...folder(result, true), trackCount: 0 }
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
