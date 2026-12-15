import type { Capabilities, Playlist, Song } from '../sdk/coda'
import { Client, list, numberId } from './client'
import { bv, songs, track } from './tracks'
import { slice } from './catalog'

const charts: Playlist[] = [
  { id: 'chart:hot', title: '哔哩哔哩热歌榜 · 关联投稿', type: 'chart' },
  { id: 'chart:mv', title: '热歌 MV · 音频', type: 'chart' },
  { id: 'chart:music', title: '音乐区推荐', type: 'playlist' }
]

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
  async function music(page = revision) {
    const result = await api.get('web-interface/region/feed/rcmd',
      { from_region: 1003, display_id: page, request_cnt: 20, device: 'web', plat: 30 }, { group: 'feed' })
    return songs(api, list(result.archives))
  }
  async function chart(id: string): Promise<Song[]> {
    if (id === 'chart:music') return music()
    if (!charts.some(c => c.id === id)) api.fail('not-found', '榜单不存在')
    const hits = await popular()
    if (id === 'chart:mv') return songs(api, hits.map(h => ({ bvid: h.mv_bvid })))
    // A trending song's linked creation may be a cover. Never substitute the
    // record label's artist, duration or album for the actual recording.
    return hits.filter(h => bv(h.creation_bvid) && numberId(h.creation_first_cid)).map(h =>
      track({ bvid: h.creation_bvid, cid: h.creation_first_cid, title: h.creation_title, aid: h.creation_aid,
        duration: h.creation_duration, cover: h.creation_cover, mid: h.creation_up, author: h.creation_nickname }))
  }
  const capabilities: Capabilities = {
    'recommendations@1': {
      dailyTitle: '热歌榜关联投稿', getDailySongs: () => chart('chart:hot'),
      getRecommendedSongs: () => music(), getPersonalFm: () => music(++revision),
      async getRecommendedCollections(limit) { return charts.slice(0, limit) }
    },
    'coda.home@1': {
      modules: ['music', 'hot', 'collections', 'similar'], continuousMix: 'personalFM',
      blocks: [{ slot: 'music', title: '音乐区推荐', layout: 'songs' },
        { slot: 'hot', title: '热门音乐', layout: 'songs', optional: true },
        { slot: 'collections', title: '榜单与 MV', layout: 'playlists' }],
      async getHomeFeed(refresh) {
        if (refresh) revision++
        const [feed, hot] = await Promise.allSettled([music(), chart('chart:hot')])
        api.check()
        if (feed.status === 'rejected' && hot.status === 'rejected') throw feed.reason
        return { music: feed.status === 'fulfilled' ? feed.value : [], hot: hot.status === 'fulfilled' ? hot.value : [], collections: charts }
      }
    },
    'coda.charts@1': {
      async getToplists() { return charts.filter(c => c.type === 'chart') },
      async getToplistPreview(p) { return (await chart(p.id)).slice(0, 3) }
    },
    'explore@1': {
      shelves: [{ id: 'music', title: '哔哩哔哩音乐', tier: 'popular' }],
      async getSectionItems(id, offset, limit) { return slice(id === 'music' ? charts : [], offset, limit) }
    }
  }
  return { chart, capabilities }
}
