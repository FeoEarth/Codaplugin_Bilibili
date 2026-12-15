import { Client, list, numberId, type Row } from './client'
import { image } from './tracks'

export const favorites = { group: 'fav', ttl: 30000 }

export async function favoritePage(api: Client, id: string, pn = 1) {
  const media_id = numberId(id)
  if (!media_id) api.fail('not-found', '收藏夹编号无效')
  const data = await api.get('v3/fav/resource/list', { media_id, pn, ps: 20, platform: 'web' }, favorites)
  if (!data.info || String(data.info.id) !== media_id) api.fail('not-found', '收藏夹不存在或无权访问')
  return data
}

// Preserve the user's custom cover. Some folders only expose a thumbnail
// on their first available video. Do not use an expired item's placeholder.
export function favoriteCover(info: Row, media?: unknown): string | undefined {
  const custom = image(info.cover)
  if (custom) return custom
  for (const row of list(media)) {
    if (row.attr || (row.type !== 2 && row.type !== 12)) continue
    const cover = image(row.cover) || image(row.pic)
    if (cover) return cover
  }
}
