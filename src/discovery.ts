import type { Capabilities, Playlist, Song } from '../sdk/coda'
import { Client, code, list, numberId, type Row } from './client'
import { bv, image, songs, track, view } from './tracks'
import { slice } from './catalog'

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
  return hits.filter(h => bv(h.mv_bvid)).map(h => ({ bvid: h.mv_bvid, cover: h.mv_cover }))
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
  let revision = 1
  async function archives(page = revision) {
    const result = await api.get('web-interface/region/feed/rcmd',
      { from_region: 1003, display_id: page, request_cnt: 20, device: 'web', plat: 30 }, { group: 'feed' })
    return list(result.archives).filter(r => bv(r.bvid))
  }
  async function chart(id: string): Promise<Song[]> {
    if (id === 'chart:music') return songs(api, await archives())
    if (id === 'chart:mv') return songs(api, mvs(await popular()))
    if (id === 'chart:hot') return uploads(await popular()).map(row => track(row))
    return api.fail('not-found', '榜单不存在')
  }

  // The featured cards read the listing directly, without opening a playlist.
  // Use the same response for the cards and rows, even during a refresh.
  async function overview(requested: Playlist[]) {
    const [ranking, region] = await Promise.allSettled([
      requested.some(p => p.type === 'chart') ? popular() : [],
      requested.some(p => p.id === 'chart:music') ? archives() : []
    ])
    api.check()
    if (ranking.status === 'rejected' && (region.status === 'rejected' || !region.value.length)) throw ranking.reason
    const hits = ranking.status === 'fulfilled' ? ranking.value : []
    if (region.status === 'rejected' && !hits.length) throw region.reason
    const hot = uploads(hits), feed = region.status === 'fulfilled' ? region.value : []
    const collections: Playlist[] = []
    const used = new Set<string>()
    for (const card of requested) {
      const rows: Row[] = card.id === 'chart:hot' ? hot : card.id === 'chart:music' ? feed : mvs(hits)
      if (!rows.length) continue
      const images = rows.map(r => image(r.cover) || image(r.pic)).filter((url): url is string => !!url)
      // Coda reserves the first two daily covers for the daily and FM cards.
      const choices = card.id === 'chart:hot' && images.length > 2 ? images.slice(2) : images
      let coverUrl: string | undefined = choices.find(url => !used.has(url)) || images[0]
      if (!coverUrl) {
        try { coverUrl = image((await view(api, rows[0].bvid)).pic) }
        catch (e) {
          api.check()
          if (code(e) !== 'not-found' && code(e) !== 'network') throw e
        }
      }
      if (!coverUrl) continue
      used.add(coverUrl)
      collections.push({ ...card, coverUrl })
    }
    return { collections, hot, feed }
  }
  const capabilities: Capabilities = {
    'recommendations@1': {
      dailyTitle: '热歌榜关联投稿', getDailySongs: () => chart('chart:hot'),
      getRecommendedSongs: () => chart('chart:music'),
      async getPersonalFm() { return songs(api, await archives(++revision)) },
      async getRecommendedCollections(limit) { return (await overview(charts.slice(0, limit))).collections }
    },
    'coda.home@1': {
      modules: ['music', 'hot', 'collections', 'similar'], continuousMix: 'personalFM',
      blocks: [{ slot: 'music', title: '音乐区推荐', layout: 'songs' },
        { slot: 'hot', title: '热门音乐', layout: 'songs', optional: true },
        { slot: 'collections', title: '榜单与 MV', layout: 'playlists' }],
      async getHomeFeed(refresh) {
        if (refresh) revision++
        const { feed, hot, collections } = await overview(charts)
        const music = await songs(api, feed).catch(error => {
          api.check()
          if (!hot.length) throw error
          return []
        })
        return { music, hot: hot.map(row => track(row)), collections }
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
