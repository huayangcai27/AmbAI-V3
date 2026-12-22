import fs from "node:fs"
import path from "node:path"
import type { Project, Build } from "../shared/types"
import type { IssueRef } from "../shared/agent"
import { targetIndex } from "./agentKnowledge"
import { binaryFiles } from "./build"
import { decodeBytes, safe, sha } from "./files"
import { hexRange } from "./firmware"

const addr = (n: number) => "0x" + n.toString(16).toUpperCase().padStart(8, "0")
const interval = (start: number, end: number) => "[" + addr(start) + ", " + addr(end) + ")"
const key = (file: string) => file.replaceAll("\\", "/").toLowerCase()

function resolveIssue(p: Project, issue: IssueRef) {
  const owners = targetIndex(p).owners(issue.path)
  const candidates = p.targets.filter(t => !issue.role ||
    p.product?.bindings.some(b => b.targetId === t.id && b.role === issue.role))
  const direct = candidates.filter(t => [t.project, t.linker, t.options?.regions.IROM1?.source]
    .some(file => file && key(file) === key(issue.path)))
  const targets = direct.length ? direct : candidates.filter(t => owners?.includes(t.id))
  const active = p.targets.find(t => t.id === p.active)
  const preferred = targets.filter(t => t.backend === active?.backend)
  return targets.find(t => t.id === p.active) ?? (targets.length === 1 ? targets[0] :
    preferred.length === 1 ? preferred[0] : undefined)
}

// 只读固定目标的文件，不接受模型或页面指定的任意产物路径。
export async function projectEvidence(p: Project, issue: IssueRef, version: number,
  permits: (absolute: string) => boolean, verified: (scope: Project) => Promise<Build | undefined>) {
  const t = resolveIssue(p, issue)
  const lines: string[] = [], hashes: string[] = []
  const note = (text: string) => lines.push(text)
  const relative = (file: string) => path.relative(p.root, file).replaceAll("\\", "/")
  const read = async (file: string, limit: number, source = false) => {
    const absolute = safe(p.root, relative(file))
    if (source && !permits(absolute)) throw Error()
    const stat = await fs.promises.lstat(absolute)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit ||
      key(fs.realpathSync.native(absolute)) !== key(absolute)) throw Error()
    const data = await fs.promises.readFile(absolute)
    if (data.length > limit || (source && !permits(absolute))) throw Error()
    const hash = sha(data)
    hashes.push(relative(file), hash)
    return { data, hash }
  }
  if (!t) note("无法唯一关联问题与工程目标，未引用其他目标的文件。")
  else {
    note([...new Set([issue.role?.toUpperCase(), t.name, t.backend, t.device].filter(Boolean))].join(" · "))
    note("工程配置  " + t.project)
    const scope = { ...p, active: t.id }
    if (issue.category === "partition") {
      // AT32F423 DS V2.02 表 1，限已核实的两个订货型号。型号来自工程，未读实物。
      const known = /^AT32F423[RC]CT7$/i.test(t.device)
      const base = 0x08000000, end = base + 0x40000
      note(known ? "按工程型号及 AT32F423 数据手册表 1，主 Flash 256 KiB " + interval(base,end) :
        "未核实该芯片的物理 Flash 范围，不能判定物理越界。")
      const start = Number(t.flashOrigin), size = Number(t.flashLength)
      const valid = (a: number, n: number) => Number.isSafeInteger(a) && Number.isSafeInteger(n) &&
        a >= 0 && n > 0 && a+n <= 0x100000000
      let linkage = "", image = "未取得可核验的 HEX，无法判断实际镜像范围。"
      const region = (name: string, a: number, n: number, mapRegion?:string) => {
        if (!valid(a,n)) return note(name + " 区间无效或缺失")
        let line = name + "  " + interval(a,a+n) + "，长度 " + addr(n)
        if (known && a >= base && a < end && a+n > end) {
          line += "，上限超出主 Flash " + (a+n-end)/1024 + " KiB"
          if (mapRegion) linkage = "MAP 中的 " + mapRegion + " 上限超出主 Flash " + (a+n-end)/1024 + " KiB。"
        } else if (known && (a < base || a >= end)) line += "，起址在主 Flash 外"
        note(line)
      }
      region(t.backend === "GCC" ? "预设" : "CPU/IROM",start,size)
      const area = t.options?.regions.IROM1
      if (t.backend === "GCC") {
        if (area?.source) region(area.source,Number(area.start),Number(area.size))
      } else {
        if (area?.enabled === false) note("IROM1 未启用")
        else if (area) region(area.source || "IROM1",Number(area.start),Number(area.size))
        note(t.options?.linker?.targetLayout === true && !t.linker ? "配置采用目标内存布局" :
          "需核实自定义链接设置，不能从目标页推断链接上限。")
      }
      const build = await verified(scope)
      note("\n链接与镜像 · 标为「磁盘文件」的产物未核实是否对应当前源码。")
      try {
        const [elf,hex,,map] = binaryFiles(p,t)
        const artifacts = (u: Parameters<typeof binaryFiles>[1]) => {
          const [image,h,,m] = binaryFiles(p,u)
          return [image.replace(/\.axf$/i,".sct"),h,m].map(key)
        }
        const other = [...p.targets,...(p.hiddenTargets ?? [])].filter(u=>u.id!==t.id).flatMap(artifacts)
        const parse = async (file: string, kind: string, extract: (text:string)=>void, source=false) => {
          const name = relative(file)
          if (!source && other.includes(key(file))) return note(kind+" 与其他目标共用路径，已跳过。")
          try {
            if(!fs.existsSync(safe(p.root,name))) return note(kind+" 未找到  "+name)
            const {data,hash} = await read(file,kind==="MAP" ? 16*1024*1024 : 2*1024*1024,source)
            const matched = build?.outputs.some(o => key(o.file)===key(name) && o.hash===hash)
            note(name + (matched ? "（已核验构建记录）" : "（磁盘文件）"))
            extract(data.toString("latin1"))
          } catch {
            note(kind+" 未取得可信数据，请核对文件、格式、大小和读取权限。")
          }
        }
        const layout = new Map<string,string>()
        const collect = (text:string, re:RegExp, kind:string) => {
          const matches = []
          for (const match of text.matchAll(re)) {
            matches.push(match)
            if (matches.length > 8) break
          }
          if (!matches.length) note(kind+" 未识别出明确的加载区。")
          if (matches.length>8) note("仅列出前 8 个区域。")
          for (const m of matches.slice(0,8)) {
            const [,name,a,n,max] = m
            const label = kind+" 第 "+text.slice(0,m.index).split("\n").length+" 行 "+name
            region(label+(max ? " Max" : ""),Number(a),Number(max||n),kind==="MAP" ? name : undefined)
            if(max) note("MAP Size "+addr(Number(n))+"，HEX 字节数按数据记录另计。")
            const range = a && interval(Number(a),Number(a)+Number(max||n))
            if(layout.has(name)) note(name+" 的 SCT 与 MAP 范围"+(layout.get(name)===range?"一致":"不一致，请核对构建来源"))
            if(kind==="SCT") layout.set(name,range)
          }
        }
        if(t.backend!=="GCC") {
          const custom = !!t.linker
          if(custom && !/\.sct$/i.test(t.linker)) note("未识别自定义分散加载文件。")
          else if(custom || t.options?.linker?.targetLayout===true)
            await parse(custom?safe(p.root,t.linker):elf.replace(/\.axf$/i,".sct"),"SCT",
              text=>collect(text,/^[ \t]*(LR_\w+)\s+(0x[\da-f]+)\s+(0x[\da-f]+)\s*\{/gim,"SCT"),custom)
        }
        await parse(map,"MAP",text=>collect(text,t.backend==="GCC" ?
          /^[ \t]*(FLASH)\s+(0x[\da-f]+)\s+(0x[\da-f]+)\b/gim :
          /^[ \t]*Load Region (\w+) \(Base:\s*(0x[\da-f]+),\s*Size:\s*(0x[\da-f]+),\s*Max:\s*(0x[\da-f]+)[,)]/gim,"MAP"))
        await parse(hex,"HEX",text=>{
          const h = hexRange(text,0,0x100000000)
          note("HEX 有效数据 "+h.count+" 字节，首地址 "+addr(h.start)+"，最后字节 "+addr(h.end))
          if(valid(start,size)) note(h.start>=start && h.end<start+size ? "HEX 在工程声明区间内。" : "HEX 存在工程声明区间外的数据。")
          image = !known ? "已解析 HEX，芯片范围待核实。" : h.start>=base && h.end<end ?
            "此 HEX 未超出主 Flash。" : "此 HEX 含主 Flash 范围外数据，请核对各段用途。"
        })
      } catch { note("目标产物路径无法安全确认，未继续读取。") }
      lines.unshift(linkage+image)
    }
    const index = targetIndex(scope)
    const partition = issue.category==="partition"
    const headers = p.files.filter(f=>index.owners(f)?.includes(t.id) &&
      (partition ? /(^|\/)iap_record\.h$/i.test(f) : /(^|\/)version\.h$/i.test(f) || key(f)===key(issue.path) && /\.[ch]$/i.test(f)))
    note("\n源码 · 仅列出授权文件中的字面常量，未验证条件编译。")
    if (!headers.length) note("未定位到目标专属的相关源码。")
    if (headers.length>6) note("候选文件超过 6 个，仅核对前 6 个。")
    for(const file of headers.slice(0,6)) {
      try {
        const {data} = await read(safe(p.root,file),512*1024,true)
        const defines = decodeBytes(data).text.replace(/\/\*[\s\S]*?(?:\*\/|$)/g,comment=>comment.replace(/[^\n]/g," "))
          .split(/\r?\n/).flatMap((line,i)=>{
          const legacy = !partition && line.match(/^\s*SoftData\.(Softversion|Softcode)\s*=\s*(0x[\da-f]+|\d+)[UL]*\s*;/i)
          if(legacy) return issue.role==="iap" && legacy[1].toLowerCase()==="softversion" ? [] :
            [file+":"+(i+1)+"  SoftData."+legacy[1]+" = "+legacy[2]]
          const m = line.match(/^\s*#\s*define\s+(\w+)\s+(0x[\da-f]+|\d+)[UL]*\s*(?:$|\/\/|\/\*)/i)
          if (!m || !(partition ? /^IAP_APP_(BASE|END)$/ : /^(FIRMWARE_SOFTWARE_CODE|SOFTWARE_CODE|SOFTWARE_VERSION|FW_RELEASE_NUMBER|FW_DEVELOPMENT_NUMBER|FW_VERSION_IS_TEST)$/).test(m[1])) return []
          if(!partition && issue.role==="iap" && !/^(FIRMWARE_)?SOFTWARE_CODE$/.test(m[1])) return []
          return [file+":"+(i+1)+"  "+m[1]+" = "+m[2]]
        })
        note(defines.slice(0,10).join("\n") || file+" 未找到可直接核实的常量。")
      } catch { note("相关源码未获授权或不可读取，可在「项目知识 → 资料授权」核对。") }
    }
  }
  const text = lines.join("\n")
  const digest = sha(JSON.stringify([p.root,p.uid,p.active,t?.id,version,issue.category,issue.path,issue.role,issue.message,text,hashes]))
  return { ...issue, text, digest }
}
