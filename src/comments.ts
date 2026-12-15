import type { Capabilities, Comment } from '../sdk/coda'
import { Client, list, numberId, type Row } from './client'
import { aidOf, image, text } from './tracks'

function comments(rows: Row[]): Comment[] {
  return rows.map(r => ({
    id: numberId(r.rpid_str || r.rpid), content: text(r.content?.message), time: r.ctime * 1000,
    user: { id: Number(r.mid), nickname: text(r.member?.uname), avatarUrl: image(r.member?.avatar) },
    likedCount: r.like, liked: r.action === 1
  })).filter(r => r.id && r.content && r.time > 0)
}

export function discussion(api: Client): NonNullable<Capabilities['coda.comments@1']> {
  const replyId = (id: string) => numberId(id) || api.fail('not-found', '评论编号无效')
  async function write(path: string, fields: Record<string, string>) {
    await api.post('v2/reply/' + path, { type: '1', ...fields })
    api.invalidate('comments')
  }
  return {
    needsLogin: false,
    async getComments(song, sort, offset, limit) {
      const oid = await aidOf(api, song)
      const data = await api.get('v2/reply', { oid, type: 1, sort: sort === 'latest' ? 0 : 2,
        pn: 1 + Math.floor(offset / 20), ps: 20 }, { group: 'comments', ttl: 30000 })
      const items = comments(list(data.replies)).slice(offset % 20, offset % 20 + limit)
      const total = data.page?.count || 0
      return { comments: items, total, hasMore: items.length > 0 && offset + items.length < total,
        hotComments: offset === 0 && sort === 'latest' ? comments(list(data.hots)) : undefined }
    },
    async likeComment(song, id, liked) {
      await write('action', { oid: await aidOf(api, song), rpid: replyId(id), action: liked ? '1' : '0' })
    },
    async postComment(song, content, replyTo) {
      const reply = replyTo ? replyId(replyTo) : '0'
      await write('add', { oid: await aidOf(api, song), message: content, root: reply, parent: reply, plat: '1' })
    },
    async deleteComment(song, id) {
      await write('del', { oid: await aidOf(api, song), rpid: replyId(id) })
    }
  }
}
