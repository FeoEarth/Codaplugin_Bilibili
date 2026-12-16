// AudioFileStream can report only the first fragment's frame count for AAC
// with roll recovery and an edit list. Keep other tracks on the CDN.
export const maxInlineBytes = 8 * 1024 * 1024
type Bytes = Uint8Array

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('unsupported AAC layout')
}
function u32(b: Bytes, i: number) {
  check(i >= 0 && i + 4 <= b.length)
  return b[i] * 16777216 + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3]
}
function boxes(b: Bytes, prefix = false) {
  const rows = []
  for (let i = 0; i < b.length;) {
    if (prefix && i + 8 > b.length) break
    const n = u32(b, i)
    check(n >= 8 && rows.length < 1024)
    if (prefix && i + n > b.length) break
    check(i + n <= b.length)
    rows.push({ name: String.fromCharCode(...b.subarray(i + 4, i + 8)), offset: i, body: b.subarray(i + 8, i + n) })
    i += n
  }
  return rows
}
function one(b: Bytes, name: string) {
  const matches = boxes(b).filter(x => x.name === name)
  check(matches.length === 1)
  return matches[0].body
}

// ISO 14496-1 descriptor lengths use up to four 7-bit groups.
function descriptor(b: Bytes, i: number, tag: number) {
  check(b[i++] === tag)
  let n = 0
  for (let j = 0; j < 4; j++) {
    const v = b[i++]
    n = n * 128 + (v & 127)
    if (v < 128) {
      check(i + n <= b.length)
      return b.subarray(i, i + n)
    }
  }
  throw new Error('invalid descriptor')
}
function aacConfig(stsd: Bytes, rate: number, step: number) {
  check(u32(stsd, 4) === 1)
  const sample = one(stsd.subarray(8), 'mp4a')
  const es = descriptor(one(sample.subarray(28), 'esds'), 4, 3)
  check((es[2] & 0xe0) === 0)
  const decoder = descriptor(es, 3, 4)
  check(decoder[0] === 0x40 && decoder[1] === 0x15)
  const asc = descriptor(decoder, 13, 5)
  check(asc.length >= 2)
  const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]
  const type = asc[0] >> 3
  const index = (asc[0] & 7) * 2 + (asc[1] >> 7)
  const channels = (asc[1] >> 3) & 15
  check(index < rates.length && (channels === 1 || channels === 2))
  if (type === 5) {
    // HE-AAC: ADTS carries the LC core rate. SBR doubles the output rate.
    const output = (asc[1] & 7) * 2 + (asc[2] >> 7)
    check(asc.length >= 4 && ((asc[2] >> 2) & 31) === 2 && (asc[2] & 3) === 0 &&
      rates[output] === 2 * rates[index] && rates[output] === rate && step === 2048)
  } else {
    check(type === 2 && !(asc[1] & 7) && rates[index] === rate && step === 1024)
  }
  return { index, channels }
}

export function appleLayout(head: Bytes) {
  try {
    const top = boxes(head, true)
    const moov = top.find(x => x.name === 'moov')?.body
    const sidx = top.find(x => x.name === 'sidx')?.body
    check(moov && sidx && sidx[0] <= 1)
    const pos = sidx[0] ? 28 : 20
    const fragments = u32(sidx, pos) & 65535
    check(fragments > 1 && sidx.length === pos + 4 + fragments * 12)
    const trak = one(moov, 'trak'), mdia = one(trak, 'mdia')
    const stbl = one(one(mdia, 'minf'), 'stbl')
    const group = one(stbl, 'sgpd')
    check(u32(group, 4) === 0x726f6c6c) // roll
    const edit = one(one(trak, 'edts'), 'elst')
    check(u32(edit, 0) === 0 && u32(edit, 4) === 1 && u32(edit, 12) === 0 && u32(edit, 16) === 65536)
    const trex = one(one(moov, 'mvex'), 'trex')
    const track = u32(trex, 4), step = u32(trex, 12)
    const mdhd = one(mdia, 'mdhd')
    check(mdhd[0] <= 1 && track === u32(sidx, 4))
    const rate = u32(mdhd, mdhd[0] ? 20 : 12)
    return { fragments, track, rate, step, ...aacConfig(one(stbl, 'stsd'), rate, step) }
  } catch { return }
}

// Validate the complete fragment sequence before returning any audio. Copy
// compressed packets directly into one bounded output, without decoding.
export function toADTS(input: Bytes, expectedMs: number) {
  try {
    check(input.length <= maxInlineBytes)
    const layout = appleLayout(input.subarray(0, 4096))
    check(layout)
    const { fragments, track, rate, step, index, channels } = layout
    const top = boxes(input)
    const out = new Uint8Array(Math.min(maxInlineBytes, input.length + 3 * 32768))
    let dst = 0, ticks = 0, packets = 0, count = 0
    for (let k = 0; k < top.length; k++) {
      const m = top[k]
      if (m.name !== 'moof') {
        check(m.name !== 'mdat')
        continue
      }
      const traf = one(m.body, 'traf'), h = one(traf, 'tfhd'), d = one(traf, 'tfdt'), r = one(traf, 'trun')
      const flags = u32(r, 0), n = u32(r, 4)
      check(u32(h, 0) === 0x20000 && u32(h, 4) === track && (flags === 0x201 || flags === 0x301))
      check((u32(d, 0) === 0 || (u32(d, 0) === 0x1000000 && u32(d, 4) === 0)) && u32(d, d.length - 4) === ticks)
      const data = top[++k]
      check(data?.name === 'mdat' && m.offset + u32(r, 8) === data.offset + 8)
      packets += n
      count++
      check(n > 0 && packets <= 32768 && count <= fragments)
      let src = 0, pos = 12
      for (let i = 0; i < n; i++) {
        let delta = step
        if (flags === 0x301) {
          delta = u32(r, pos)
          pos += 4
          check(delta === step || (count === fragments && i === n - 1 && delta > 0 && delta <= step))
        }
        ticks += delta
        const size = u32(r, pos), length = size + 7
        pos += 4
        check(size > 0 && length < 8192 && src + size <= data.body.length && dst + length <= out.length)
        out.set([0xff, 0xf1, 0x40 | index << 2 | channels >> 2, (channels & 3) << 6 | length >> 11,
          (length >> 3) & 255, (length & 7) << 5 | 31, 0xfc], dst)
        out.set(data.body.subarray(src, src + size), dst + 7)
        src += size
        dst += length
      }
      check(pos === r.length && src === data.body.length)
    }
    const durationMs = Math.round(ticks * 1000 / rate)
    check(count === fragments && durationMs > 0 && Math.abs(durationMs - expectedMs) < 1000)
    return { audio: out.subarray(0, dst), durationMs }
  } catch { return }
}
