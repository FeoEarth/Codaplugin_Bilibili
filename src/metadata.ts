// Keep performance variants in brackets: Coda's RecordingTitle reads these
// from Song.title, even when another plugin cannot see our private data.
const versions = [
  [/翻唱|翻弹|翻奏|翻自|\bcover\b|AI(?:翻|歌手|声线)/i, '翻唱'],
  [/现场|現場|演唱[会會]|\blive\b/i, '现场'],
  [/混音版|混音重制|\b(?:remix|rmx)\b/i, 'Remix'], [/\bdj\b|慢摇/i, 'DJ'],
  [/加速|倍速|sped\s*up|nightcore/i, '加速版'], [/降速|减速|慢速|slowed/i, '慢速版'],
  [/伴奏|纯音乐|純音樂|instrumental|off vocal/i, '伴奏'], [/钢琴版|鋼琴版|piano ver/i, '钢琴版'],
  [/吉他版|guitar ver/i, '吉他版'], [/不插电|不插電|acoustic|unplugged/i, '不插电'],
  [/女声版|女生版/, '女声版'], [/男声版|男生版/, '男声版'], [/粤语版|粵語版/, '粤语版'],
  [/日[文语]版/, '日语版'], [/英[文语]版/, '英文版'], [/\bdemo\b|小样/i, 'Demo'],
  [/片段|short ver|tv size/i, '片段'], [/串烧|歌单|合集|连播|首精选|\d+首|medley/i, '合集'],
  [/\bMV\b|音乐录影带/i, 'MV']
] as const
const collection = /[《「][^》」]+[》」]\s*[+×、&和与]\s*[《「]|《[^》]+[+×][^》]+》|混剪|串烧|串燒|串联|一小时|小时循环/
const commentary = /reaction|翻唱挑战赛|乐评|教学|教程|解析|解说|教你|扒谱|乐理|赏析|看完|盘点/i
const noise = /(?:官方|高清|超清|无损|音质|纯享|修复|重制|重置|动态|歌词|字幕|珍藏|Hi[- ]?Res|\b[248]K\b|\d{3,4}p|\bMV\b|\bHD\b|lyrics?|visualizer)/i

function clean(s: string) {
  return s.trim().replace(/^(?:【[^】]*】|\[[^\]]*\])\s*/g, '')
    .replace(/(?:\s*(?:【[^】]*】|\[[^\]]*\]))+$/, '')
    .replace(/[（(]([^()（）]+)[）)]/g, (all, note) =>
      noise.test(note) || versions.some(([re]) => re.test(note)) ? '' : all)
    .replace(/(?:\s+|^)(?:官方)?(?:MV\b|动态歌词|歌词版|Hi[- ]?Res|无损音质|超清修复|\d{3,4}P修复|[248]K修复|Live\b|Remix\b|翻唱版|现场版|伴奏版|加速版|慢速版).*$/i, '')
    .replace(/[丨|｜“].*$/, '').replace(/^[-–—－:：\s]+|[-–—－:：\s]+$/g, '').trim()
}
function performer(s?: string) {
  if (!s) return ''
  const who = clean(s).replace(/^(?:歌手|演唱|主唱|翻唱|vocal)\s*[:：]\s*/i, '')
  if (!who || who.length > 40 || /[【】《》「」！？!?,，。：:“”~、]|的(?:歌|经|成|新|神|一|翻)|推荐|原唱|好听|精选|经典|首发|最爱|终于|神曲|歌曲|翻唱|演唱|现场|版本|合集|歌词|收录|发行|一响|分享|听完|闭眼|来听|纯享|播放|循环|\d+年/.test(who)
    || noise.test(who) || commentary.test(who) || versions.some(([re]) => re.test(who))) return ''
  if (/[\u3400-\u9fff]/.test(who) && !/[a-z&/]/i.test(who) && who.length > 9) return ''
  return who
}

export function credit(raw: string, parent: string, multi: boolean, duration: number, desc: string, known?: Set<string>) {
  const title = multi ? raw.replace(/^\s*(?:P\s*)?\d{1,4}\s*[.、．]\s*/i, '') : raw
  const metadata = multi ? '' : desc.slice(0, 1600).replace(/\r/g, '')
  const cover = /(?:^|\n)\s*(?:翻唱|翻唱者|cover by)\s*[:：]\s*([^\n，,。|【】]+)/i.exec(metadata)?.[1]
  const coverBy = /(?:\bcover\s+by\s*[:：]?\s+)([^，,。|【】()（）《》]+)/i.exec(title)?.[1]
    || /^【([^【】]{1,12})翻唱】/.exec(title)?.[1]
  const tags = versions.filter(([re, kind]) => re.test(title) ||
    (kind === '翻唱' && (!!cover || /(?:^|\n)\s*作品类型\s*[:：]\s*原曲翻唱/.test(metadata))) || (multi && kind !== '合集' && re.test(parent))).map(([, kind]) => kind)
  const anthology = tags.includes('合集') || duration > 1200 || collection.test(title)
  if (anthology || commentary.test(title)) return { name: title, singer: '', tags, anthology }

  const isCover = tags.includes('翻唱')
  const explicit = /(?:演唱|翻唱|歌手|主唱|vocal|cover by)\s*[:：]\s*([^\n，,。\[\]【】《》|丨｜]+)/i.exec(title)?.[1]
    || /(?:^|\n)\s*(?:演唱|歌手|主唱|vocal)\s*[:：]\s*([^\n，,。|【】]+)/i.exec(metadata)?.[1]
  const named = /(?:^|\n)\s*(?:歌名|歌曲名|曲名|歌題)\s*[:：]\s*([^\n|丨｜]+)/.exec(metadata)?.[1]?.trim()
  const original = /^【([^【】]{1,16}?)(?:原创|原創)(?:曲|歌曲)?】/.exec(title)?.[1]
  let singer = performer(cover || coverBy || explicit || (!isCover ? original : ''))
  const quoted = /《([^》]{1,100})》/.exec(title) || /^\s*(?:【[^】]*】\s*)*「([^」]{1,100})」/.exec(title)
  const before = quoted ? title.slice(0, quoted.index) : ''
  let name = clean(title) || title
  if (quoted && !/(?:专辑|电影|影视剧|电视剧|动画|游戏|改编自|原曲)\s*$/.test(before)) {
    name = clean(quoted[1]) || quoted[1].trim()
    if (!singer && !isCover) {
      const after = title.slice(quoted.index + quoted[0].length).trim()
      singer = performer(before) || performer(after.split(/[丨|｜【“「]/)[0])
    }
  } else {
    name = name.replace(/「[^」]+」.*$/, '').trim()
    const pair = /^(.{1,60}?)(\s+[-–—－]\s+|[-–—－])(.{1,80})$/.exec(name)
    if (pair) {
      const left = pair[1].trim(), right = pair[3].trim()
      const first = right.split(/\s+/)[0]
      const label = named?.replace(/^《|》$/g, '')
      // For an unspaced dash, either side could be the artist. Only reverse
      // with independent evidence, and never infer a cover's performer.
      const inParent = (s: string) => multi && s.length > 1 && parent.includes(s)
      if (singer) {
        if (left === singer) name = right
        if (right === singer) name = left
      } else if (!isCover) {
        const reversed = label === left || (inParent(right) && !inParent(left)) ||
          known?.has(left + '\t' + right) || known?.has(left + '\t' + first)
        const forward = label === right || (inParent(left) && !inParent(right)) ||
          known?.has(right + '\t' + left) || /\s/.test(pair[2])
        if (reversed) {
          singer = performer(known?.has(left + '\t' + first) ? first : right)
          if (singer) name = left
        } else if (forward) {
          singer = performer(left)
          if (singer) name = right
        }
      }
    } else if (named && title.includes(named) && named.length < 80) name = named.replace(/^《|》$/g, '')
  }
  if (/\bAI\b|AI翻唱|AI歌手|AI声线/i.test(title)) singer = ''
  if (!name) name = title
  const markers = tags.filter(kind => kind !== 'MV' && !name.includes('（' + kind + '）'))
  if (markers.length) name += '（' + markers.join('·') + '）'
  return { name, singer, tags, anthology }
}
