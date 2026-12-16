import type { Capabilities, Playlist, Song } from '../sdk/coda'
import { Client, code, list, numberId, type Row } from './client'
import { bv, image, songs, track, view } from './tracks'
import { slice, videoCards } from './catalog'

const charts: Playlist[] = [
  { id: 'chart:hot', title: '哔哩哔哩热歌榜 · 关联投稿', type: 'chart' },
  { id: 'chart:mv', title: '热歌 MV · 音频', type: 'chart' },
  { id: 'chart:music', title: '音乐区推荐', type: 'playlist' }
]

// A trending song's linked creation may be a cover. Use the actual upload,
// not the label's artist, duration or album.
function uploads(hits: Row[]) {
  return hits.filter(h => bv(h.creation_bvid) && numberId(h.creation_first_cid)).map(h =>
    ({ bvid: h.creation_bvid, cid: h.creation_first_cid, title: h.creation_title, aid: h.creation_aid,
      duration: h.creation_duration, cover: h.creation_cover, mid: h.creation_up, author: h.creation_nickname }))
}

function mvs(hits: Row[]) {
  return hits.filter(h => bv(h.mv_bvid)).map(h => ({ bvid: h.mv_bvid, aid: h.mv_aid, cover: h.mv_cover }))
}

export function discovery(api: Client) {
  async function popular() {
    const opts = { ttl: 1800000 }
    const data = await api.get('copyright-music-publicity/toplist/all_period', { list_type: 1 }, opts)
    const period = Object.values(data.list || {}).flatMap(list).sort((a, b) => b.publish_time - a.publish_time)[0]
    if (!numberId(period?.ID)) api.fail('unavailable', '暂无热歌榜')
    const hits = await api.get('copyright-music-publicity/toplist/music_list', { list_id: period.ID }, opts)
    return list(hits.list).sort((a, b) => a.rank - b.rank)
  }
  let revision = 1, nextPage = 1
  async function archives(page = revision) {
    const result = await api.get('web-interface/region/feed/rcmd',
      { from_region: 1003, display_id: page, request_cnt: 20, device: 'web', plat: 30 }, { group: 'feed' })
    return list(result.archives).filter(r => bv(r.bvid))
  }
  async function chart(id: string): Promise<Song[]> {
    if (id === 'chart:music') return songs(api, await archives())
    if (id === 'chart:mv') return songs(api, await videoCards(api, mvs(await popular())))
    if (id === 'chart:hot') {
      const tracks = uploads(await popular()).map(row => track(row))
      return [...new Map(tracks.map(song => [song.id, song])).values()]
    }
    return api.fail('not-found', '榜单不存在')
  }

  // Count the same resolved tracks the detail page returns. The charts
  // share the ranking request and MV identifiers are resolved in one batch.
  async function overview(requested: Playlist[]) {
    const lists = await Promise.allSettled(requested.map(p => chart(p.id)))
    api.check()
    const collections: Playlist[] = []
    const used = new Set<string>()
    let hot: Song[] = [], music: Song[] = []
    for (const [i, result] of lists.entries()) {
      if (result.status !== 'fulfilled' || !result.value.length) continue
      const card = requested[i], tracks = result.value
      if (card.id === 'chart:hot') hot = tracks
      if (card.id === 'chart:music') music = tracks
      const images = tracks.map(s => s.coverUrl).filter((url): url is string => !!url)
      // Coda reserves the first two daily covers for the daily and FM cards.
      const choices = card.id === 'chart:hot' && images.length > 2 ? images.slice(2) : images
      let coverUrl: string | undefined = choices.find(url => !used.has(url)) || images[0]
      if (!coverUrl) {
        try { coverUrl = image((await view(api, tracks[0].id.split(':')[0])).pic) }
        catch (e) {
          api.check()
          if (code(e) !== 'not-found' && code(e) !== 'network') throw e
        }
      }
      if (!coverUrl) continue
      used.add(coverUrl)
      collections.push({ ...card, coverUrl, trackCount: tracks.length })
    }
    const failed = lists.find(result => result.status === 'rejected')
    if (!collections.length && !music.length && !hot.length && failed?.status === 'rejected') throw failed.reason
    return { collections, hot, music }
  }
  const capabilities: Capabilities = {
    'recommendations@1': {
      dailyTitle: '热歌榜关联投稿', getDailySongs: () => chart('chart:hot'),
      getRecommendedSongs: () => chart('chart:music'),
      async getPersonalFm() { return songs(api, await archives(++nextPage)) },
      async getRecommendedCollections(limit) { return (await overview(charts.slice(0, limit))).collections }
    },
    'coda.home@1': {
      modules: ['music', 'hot', 'collections', 'similar'], continuousMix: 'personalFM',
      blocks: [{ slot: 'music', title: '音乐区推荐', layout: 'songs' },
        { slot: 'hot', title: '热门音乐', layout: 'songs', optional: true },
        { slot: 'collections', title: '榜单与 MV', layout: 'playlists' }],
      async getHomeFeed(refresh) {
        if (refresh) revision = ++nextPage
        return overview(charts)
      }
    },
    'coda.charts@1': {
      async getToplists() { return (await overview(charts.filter(c => c.type === 'chart'))).collections },
      async getToplistPreview(p) { return (await chart(p.id)).slice(0, 3) }
    },
    'explore@1': {
      shelves: [{ id: 'music', title: '哔哩哔哩音乐', tier: 'popular' }],
      async getSectionItems(id, offset, limit) {
        return slice(id === 'music' ? (await overview(charts)).collections : [], offset, limit)
      }
    }
  }
  return { chart, capabilities }
}
