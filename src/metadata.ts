// Coda uses bracketed version names for both lyric and audio matching.
// Keep the searchable part of the title separate from those names.
const versions = [
  [/翻唱|翻[弹彈奏]|翻自|\bcover\b|AI(?:翻|歌手|声线)/i, '翻唱'],
  [/现场|現場|演唱[会會]|音[乐樂][会會]|ライブ|\blive\b(?!\s+[a-z])|\blive\s+(?:at|in|from|ver)\b/i, '现场'],
  [/混音版|混音重制|\b(?:remix|rmx)\b/i, 'Remix'], [/\bdj\b|慢[摇搖]/i, 'DJ'],
  [/加速|倍速|sped\s*up|nightcore/i, '加速版'], [/降速|[减減]速|慢速|slowed/i, '慢速版'],
  [/伴奏|纯音乐|純音樂|instrumental|off\s*vocal|\b(?:inst|karaoke)\b|オフボーカル/i, '伴奏'],
  [/[钢鋼]琴版|piano ver/i, '钢琴版'], [/吉他版|guitar ver/i, '吉他版'],
  [/不插[电電]|acoustic|unplugged/i, '不插电'], [/交[响響]版|orchestral? ver/i, '交响版'],
  [/女[声聲生]版/, '女声版'], [/男[声聲生]版/, '男声版'], [/(?:合|对|對)唱版|\bduet\b/i, '合唱版'],
  [/[粤粵][语語]版/, '粤语版'], [/(?:[国國][语語]|普通[话話])版/, '国语版'],
  [/日[文语語]版|japanese ver/i, '日语版'], [/英[文语語]版|english ver/i, '英文版'],
  [/[韩韓][文语語]版|korean ver/i, '韩语版'], [/\bdemo\b|小[样樣]/i, 'Demo'],
  [/加[长長]版|\bextended\b/i, '加长版'], [/剪[辑輯]版|radio edit/i, '剪辑版'],
  [/片段|short ver|tv\s*(?:size|版)/i, '片段'],
  [/串[烧燒]|歌[单單]|合集|[连連]播|首精[选選]|\d+\s*首|medley/i, '合集'],
  [/\bMV\b|音乐录影带/i, 'MV']
] as const

const collection = /[《「][^》」]+[》」]\s*[+×、&和与]\s*[《「]|《[^》]+[+×][^》]+》|混剪|串联|一小时|小时循环/
const commentary = /reaction|翻唱挑战赛|乐评|教学|教程|解析|解说|教你|扒谱|乐理|赏析|看完|盘点/i
const noise = /官方|高清|超清|无损|音质|纯享|修复|重制|重置|动态|歌[词詞]|字幕|珍藏|Hi[- ]?Res|\b[248]K\b|\d{3,4}p|\b(?:MV|HD|UHD|FLAC|lyrics?|visualizer|official|remastered)\b/i
const badges = /【[^【】]+】|\[[^\[\]]+\]/g
const variant = (s: string) => versions.some(([re]) => re.test(s))
const suffix = /\s+(?:live(?:\s+(?:at|in|from)\b.*)?|remix|翻唱版|现场版|伴奏版|加速版|慢速版|纯享版|高清|无损|[248]K|HD)\s*$/i
const promotion = /的(?:歌|经|成|新|神|一|翻)|推荐|好听|精选|经典|首发|最爱|终于|神曲|歌曲|版本|收录|发行|一响|分享|听完|闭眼|来听|播放|循环|\d+年|入耳|治愈|一首|一曲|完整版|原版|前奏|高能|热歌/
const nonVocal = /原唱|翻唱|演唱|主题曲|片[头尾]曲|插曲|原声|群星|华语|欧美|^UP主|作词|作曲|编曲|填词|混音|出品|投稿|背景音乐|^BGM$|^歌手$/i
const category = /古风|国风|流行|民谣|摇滚|纯音|怀旧|金曲|高音|搬运|自制|音频|单曲|试听|音乐|双语|中字|翻制|剪辑|翻译|动态|翻录|^(?:OST|BGM|OP|ED|MAD|AMV|PV|P\d+|BV\w+|[A-Z]{1,3}区)$/i

function clean(s: string) {
  return s.replace(badges, ' ').trim()
    .replace(/[（(]([^()（）]+)[）)]/g, (all, note) => noise.test(note) || variant(note) ? ' ' : all)
    .replace(/\s+(?:官方)?(?:MV\b|动态歌词|歌词版|Hi[- ]?Res|无损音质|超清修复|\d{3,4}P修复|[248]K修复|官方音频|official\s+(?:music\s+)?(?:video|audio|lyrics?)\b|lyrics?\s+video\b).*$/i, '')
    .replace(/\s+(?:翻唱者?|演唱者?|主唱|歌手|artist|vocals?)\s*[:：].*$/i, '')
    .replace(/\s+(?:cover\s+by|翻唱自)\s+.*$/i, '')
    .replace(/[丨|｜].*$|\s*“[^”]*”\s*$/, '').replace(suffix, '')
    .replace(/^[-–—－:：\s]+|[-–—－:：\s]+$/g, '').replace(/\s+/g, ' ')
}

export function performers(s: string) {
  // Leave names like AC/DC intact. A separator between Chinese credits is
  // often unspaced, even when the same credits are spaced in other catalogs.
  return s.split(/[、，＆]|\s+(?:[/&]|feat\.?|ft\.?|featuring)\s+/i)
    .flatMap(part => /[\u3400-\u9fff]/.test(part) ? part.split(/\s*[/&]\s*/) : [part])
    .map(part => part.trim()).filter(Boolean)
}

function performer(s?: string) {
  if (!s) return ''
  const who = clean(s).replace(/^(?:歌手|演唱|主唱|翻唱|vocals?|artist)\s*[:：]\s*/i, '')
  if (!who || who.length > 64 || /[【】《》「」！？!?,。：:“”~]|^\d+$/.test(who) || promotion.test(who)
    || nonVocal.test(who) || noise.test(who) || commentary.test(who) || variant(who)) return ''
  const names = performers(who)
  if (!names.length || names.length > 6 || names.some(n => /^[\u3400-\u9fff\s]{10,}$/.test(n))) return ''
  return who
}

// Prefer a quoted song to the film, show or album that contains it.
function songQuote(title: string) {
  const re = title.includes('《') ? /《([^《》]{1,100})》/g : /「([^「」]{1,100})」/g
  for (const match of title.matchAll(re)) {
    const at = match.index ?? 0
    const before = title.slice(0, at)
    const after = title.slice(at + match[0].length)
    if (/(?:专辑|电影|影视剧|电视剧|动画|游戏|改编自|原曲)\s*$/.test(before) ||
        /^\s*(?:主题曲|片[头尾]曲|插曲|OST\b|[OE]P\d*\b)/i.test(after)) continue
    if (match[0][0] === '「' && /\s[-–—－]\s/.test(before.trim())) continue
    return { before, after, name: match[1].trim() }
  }
}

function bracketArtist(before: string) {
  // Only use a stand-alone credit right next to the quoted track.
  const badge = /(?:【([^【】]+)】|\[([^\[\]]+)\])\s*$/.exec(before)
  const name = badge?.[1] || badge?.[2]
  if (!name || category.test(name) || /原[创創]|安利|首播/.test(name)) return ''
  return performer(name)
}

function partName(raw: string, page?: number) {
  // A bare number may be the song name. Only drop a space-separated
  // ordinal when it is actually this page's number.
  return raw.replace(/^(?:P\s*\d{1,4}\s*[-.．、:：\s]+|\d{1,3}\s*[.．、](?!\d)\s*|(\d{1,3})\s+)/i,
    (prefix, number) => !number || Number(number) === page ? '' : prefix).trim() || raw
}

function parentArtist(parent: string) {
  const label = /^(.{1,32}?)(?:的)?\s*(?:经典|热门|无损|精选)?\s*(?:歌曲|金曲|单曲|MV|演唱会|现场|音乐|\d+\s*首)\s*(?:精选|合[集辑]|大全|全集|\d+\s*首)/i
  const group = parent.split(/歌曲|金曲|合集|精选|演唱会/i)
  const who = label.exec(clean(parent))?.[1] || (group.length > 1 ? bracketArtist(group[0]) : '')
  return who && !category.test(who) ? performer(who) : ''
}

export function creditKey(name: string, singer: string) {
  return (name + '\t' + singer).toLowerCase().replace(/[ \u3000]+/g, ' ')
}

function splitPair(name: string, singer: string, named: string, parent: string, known?: Set<string>) {
  // Prefer a spaced separator so "A-Lin - ..." keeps the whole artist.
  const spaced = /^(.{1,64}?)\s+[-–—－]\s+(.{1,100})$/.exec(name)
  const pair = spaced || /^(.{1,64}?)[-–—－](.{1,100})$/.exec(name)
  if (!pair) return
  const left = pair[1].trim(), right = pair[2].trim()
  if (!left || !right) return
  const first = right.split(/\s+/)[0]
  const inParent = (s: string) => s.length > 1 && parent.includes(s)
  const reverse = singer ? singer === right : named ? named === left :
    (inParent(right) && !inParent(left)) || known?.has(creditKey(left, right)) || known?.has(creditKey(left, first))
  const forward = singer ? singer === left : named ? named === right :
    (inParent(left) && !inParent(right)) || known?.has(creditKey(right, left))
  if (reverse && forward) return
  if (reverse) return { name: left, singer: performer(known?.has(creditKey(left, first)) ? first : right) }
  if (forward || (!singer && !named && spaced)) return { name: right, singer: performer(left) }
}

type Context = {
  parent: string
  multi: boolean
  page?: number
  duration: number
  desc: string
  vocals: string
  cover: boolean
  known?: Set<string>
}

export function credit(raw: string, info: Context) {
  const { multi, parent, page, duration, desc, known } = info
  const title = (multi ? partName(raw, page) : raw).replace(/[\u200b\ufeff]/g, '').trim()
  // Credits and LRC headers in a video's description do not identify a
  // particular part. Never give them to every song in a compilation.
  const metadata = (multi ? title : title + '\n' + desc.slice(0, 1600)).replace(/\r\n?/g, '\n')
    .replace(/[丨|｜;；]|[\s，,]+(?=[a-z\u3400-\u9fff]{1,12}[ \t]*[:：])/gi, '\n')
  const cover = /^(?:翻唱者?|cover\s+by)[ \t]*[:：][ \t]*([^\n。【】《》]+)/im.exec(metadata)?.[1]
  const coverBy = /\bcover\s+by\b\s*[:：]?\s*([^，,。|【】()（）《》]+)/i.exec(title)?.[1]
    || /【([^【】]{1,16})翻唱】/.exec(title)?.[1]
  const quoted = songQuote(title)
  // A song can itself be called "Live Forever" or "Cover Me". Read the
  // annotations inside its quotes, and the labels around the quotes.
  const notes = quoted?.name.match(/[（(【\[][^）)】\]]+[）)】\]]/g) || []
  const context = quoted ? [quoted.before, quoted.after, ...notes, suffix.exec(quoted.name)?.[0]].join(' ') : title
  const shared = multi && !/(?:含|收录|原版|原唱|[+、/]|各[种種]版本|多版本|不同版本)/.test(parent) &&
    !/(?:原版|原唱|录音室版)/.test(title) && !variant(context)
  const tags = versions.filter(([re, kind]) => re.test(context) ||
    (kind === '翻唱' && (info.cover || !!cover || /^作品类型\s*[:：]\s*原曲翻唱/m.test(metadata))) ||
    (shared && kind !== '合集' && re.test(parent))).map(([, kind]) => kind)
  const anthology = tags.includes('合集') || duration > 1200 || collection.test(title)
  if (anthology || commentary.test(title)) return { name: title, singer: '', tags, anthology }

  const isCover = tags.includes('翻唱')
  const explicit = /(?:^|[》」【\[])(?:演唱者?|翻唱者?|主唱|vocals?)[ \t]*[:：][ \t]*([^\n。[\]【】《》]+)/im.exec(metadata)?.[1]
    || (!isCover ? /(?:^|[》」【\[])(?:歌手|artist|singer)[ \t]*[:：][ \t]*([^\n。[\]【】《》]+)/im.exec(metadata)?.[1] : '')
  const field = /^(歌名|歌曲(?:名称?)?|曲名|歌題|title|song|song title|\[ti|bgm)[ \t]*[:：][ \t]*([^\n\]]+)/im.exec(metadata)
  const named = clean((field?.[2] || '').trim().replace(/^[《「]|[》」]$/g, ''))
  const original = /【([^【】]{1,16}?)(?:原创|原創)(?:曲|歌曲)?】/.exec(title)?.[1]
  let singer = performer(cover) || performer(coverBy) || performer(info.vocals) || performer(explicit) || (!isCover ? performer(original) : '')
  let name = clean(title) || title
  if (quoted) {
    name = clean(quoted.name) || quoted.name
    if (!singer && !isCover) {
      const before = clean(quoted.before)
      const after = clean(quoted.after.split(/[丨|｜【“「]/)[0])
      singer = (!category.test(before) && performer(before)) || bracketArtist(quoted.before) ||
        (!category.test(after) ? performer(after) : '')
    }
  } else {
    name = name.replace(/「[^」]+」.*$/, '').trim()
    const pair = splitPair(name, singer, named, multi ? parent : '', known)
    if (pair && (pair.singer || named === pair.name) && (!isCover || singer)) {
      name = pair.name
      singer ||= pair.singer
    } else if (field && named && named.length < 80 && !/[-–—－]\s|[《》「」]/.test(named)) {
      // A background track or a title buried in a list of credits is not
      // sufficient evidence to rename an unrelated video.
      const songField = !/^bgm$/i.test(field[1]) && !isCover && (explicit || /^\[ar:/im.test(metadata))
      if (title.includes(named) || songField) name = named
    }
  }
  if (!singer && !isCover) {
    if (named && named === name) singer = performer(/^\[ar:([^\]\n]+)\]/im.exec(metadata)?.[1])
    if (!singer && multi) singer = parentArtist(parent)
  }
  if (/\bAI\b|AI翻唱|AI歌手|AI声线/i.test(title) || multi && /AI翻唱|AI歌手|AI声线/i.test(parent)) singer = ''
  if (!name) name = title
  const markers = tags.filter(kind => kind !== 'MV' && !name.includes('（' + kind + '）'))
  if (markers.length) name += '（' + markers.join('·') + '）'
  return { name, singer, tags, anthology }
}
