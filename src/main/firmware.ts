// 只接受已核验的 32 位小端 ARM 可执行文件，下载时另与 HEX 逐字节核对。
export interface Segment {
  address: number
  data: Buffer
}
interface LoadSegment extends Segment {
  fileOffset: number
  virtualAddress: number
}
export function armImage(binary: Buffer, origin?: number, length?: number): LoadSegment[] {
  if (
    binary.length < 52 ||
    binary.readUInt32BE(0) !== 0x7f454c46 ||
    binary[4] !== 1 ||
    binary[5] !== 1 ||
    binary.readUInt16LE(16) !== 2 ||
    binary.readUInt16LE(18) !== 40
  )
    throw Error("主产物不是 32 位小端 ARM 可执行文件")
  const offset = binary.readUInt32LE(28),
    step = binary.readUInt16LE(42),
    size = binary.readUInt16LE(44)
  if (step < 32 || !size || offset < 52 || offset + step * size > binary.length) throw Error("ELF 程序头不完整")
  const segments: LoadSegment[] = []
  for (let i = 0; i < size; i++) {
    const base = offset + i * step
    if (binary.readUInt32LE(base) !== 1) continue
    const begin = binary.readUInt32LE(base + 4),
      address = binary.readUInt32LE(base + 12),
      n = binary.readUInt32LE(base + 16)
    if (n === 0) continue
    if (n > binary.readUInt32LE(base + 20) || begin + n > binary.length || address + n > 0x100000000)
      throw Error("ELF 加载段不完整")
    if (origin != null && length != null && (address < origin || address + n > origin + length))
      throw Error("ELF 加载地址超出当前目标的闪存范围")
    segments.push({
      address,
      fileOffset: begin,
      virtualAddress: binary.readUInt32LE(base + 8),
      data: binary.subarray(begin, begin + n)
    })
  }
  if (!segments.length) throw Error("ELF 没有可加载内容")
  segments.sort((a, b) => a.address - b.address)
  if (segments.some((s, i) => i && s.address < segments[i - 1].address + segments[i - 1].data.length))
    throw Error("ELF 加载段重叠")
  return segments
}

// GNU objcopy 的稀疏 HEX 可以省去两个节之间的对齐填充。只有段、节及实际字节能同时证明时才接受。
function allocatedBytes(elf: Buffer, loads: LoadSegment[]): Segment[] {
  const table = elf.readUInt32LE(32),
    step = elf.readUInt16LE(46),
    count = elf.readUInt16LE(48)
  if (table < 52 || step < 40 || count < 2 || table + step * count > elf.length)
    throw Error("HEX 长度不同且 ELF 节表不完整")
  const grouped = new Map<LoadSegment, { offset: number; length: number; alignment: number }[]>()
  for (let i = 1; i < count; i++) {
    const item = table + i * step,
      type = elf.readUInt32LE(item + 4),
      flags = elf.readUInt32LE(item + 8)
    const size = elf.readUInt32LE(item + 20)
    // 非分配节和 SHT_NOBITS（如 .bss）没有 Flash 文件内容。
    if (!(flags & 2) || type === 8 || !size) continue
    const file = elf.readUInt32LE(item + 16),
      vma = elf.readUInt32LE(item + 12),
      alignment = elf.readUInt32LE(item + 32) || 1
    const load = loads.find(
      (s) =>
        file >= s.fileOffset &&
        file + size <= s.fileOffset + s.data.length &&
        vma === s.virtualAddress + file - s.fileOffset
    )
    if (!type || !load || (alignment & (alignment - 1)) !== 0 || vma % alignment !== 0)
      throw Error("ELF 节与加载段映射不一致")
    const entries = grouped.get(load) ?? []
    entries.push({ offset: file - load.fileOffset, length: size, alignment })
    grouped.set(load, entries)
  }
  const mapped: Segment[] = []
  for (const load of loads) {
    const parts = grouped.get(load) ?? []
    parts.sort((a, b) => a.offset - b.offset)
    let end = 0
    for (const part of parts) {
      const gap = part.offset - end
      // 不接受段首、段尾、重叠节或无法由紧随节的对齐约束解释的缺口。
      if (
        gap < 0 ||
        gap >= part.alignment ||
        (!end && gap) ||
        load.data.subarray(end, part.offset).some((b) => b !== 0)
      )
        throw Error("ELF 加载段存在无法核实的空隙")
      end = part.offset + part.length
      mapped.push({ address: load.address + part.offset, data: load.data.subarray(part.offset, end) })
    }
    if (end !== load.data.length) throw Error("ELF 节表未覆盖加载段末尾")
  }
  return mapped
}

export function hexImage(data: string, origin = NaN, size = NaN, elf?: Buffer) {
  if (
    !Number.isSafeInteger(origin) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    origin < 0 ||
    origin + size > 0x100000000
  )
    throw Error("工程缺少明确的 Flash 范围，无法核验固件")
  let base = 0,
    start = Infinity,
    end = 0,
    count = 0,
    done = false
  const regions: Segment[] = []
  for (const row of data.trim().split(/\r?\n/)) {
    if (done || !/^:(?:[a-f0-9]{2}){5,260}$/i.test(row)) throw Error("HEX 格式不正确")
    const b = Buffer.from(row.slice(1), "hex")
    if (b[0] + 5 !== b.length || b.reduce((sum, n) => sum + n, 0) % 256) throw Error("HEX 校验失败")
    const n = b[0],
      address = b.readUInt16BE(1),
      type = b[3]
    if (type === 0) {
      const first = base + address,
        last = first + n
      if (first < origin || last > origin + size || !n || address + n > 0x10000)
        throw Error("写入范围超出当前目标")
      regions.push({ address: first, data: b.subarray(4, 4 + n) })
      start = Math.min(start, first)
      end = Math.max(end, last)
      count += n
    } else if (type === 1 && !n && !address) done = true
    else if ((type === 2 || type === 4) && n === 2 && !address)
      base = b.readUInt16BE(4) * (type === 2 ? 16 : 65536)
    else if (!((type === 3 || type === 5) && n === 4 && !address)) throw Error("HEX 记录不受支持")
  }
  if (!done || !count) throw Error("HEX 未完整结束")
  regions.sort((a, b) => a.address - b.address)
  if (regions.some((r, i) => i > 0 && r.address < regions[i - 1].address + regions[i - 1].data.length))
    throw Error("HEX 数据重叠")
  if (elf) {
    const loads = armImage(elf, origin, size)
    const segments = loads.reduce((n, s) => n + s.data.length, 0) === count ? loads : allocatedBytes(elf, loads)
    if (segments.reduce((n, s) => n + s.data.length, 0) !== count)
      throw Error("HEX 与当前 ELF/AXF 的有效长度不同")
    let index = 0,
      used = 0
    for (const { address, data: bytes } of regions) {
      for (let i = 0; i < bytes.length; i++) {
        const segment = segments[index]
        if (!segment || segment.address + used !== address + i || segment.data[used] !== bytes[i])
          throw Error("HEX 与当前 ELF/AXF 数据不一致，地址 0x" + (address + i).toString(16))
        if (++used === segment.data.length) {
          index++
          used = 0
        }
      }
    }
  }
  return { start, end: end - 1, count, regions }
}
export function hexRange(data: string, origin = NaN, size = NaN, elf?: Buffer) {
  const { start, end, count } = hexImage(data, origin, size, elf)
  return { start, end, count }
}
