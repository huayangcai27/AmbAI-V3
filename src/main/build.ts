import { productOrder } from "../shared/keil"
import { tr } from "./dialogText"
import { requestConfirm } from "./permissions"
import path from "node:path"
import fs from "node:fs"
import { randomUUID } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import type { Project, Target, BuildAction, Build, Artifact, Diagnostic } from "../shared/types"
import { atomic, safe, sha, ensure, inside } from "./files"
import { Worker, execute, needed, decodeLog } from "./tools"
import { armImage, hexRange } from "./firmware"
import { uv4ExitOutcome, type KeilBuildPort } from "./keilDriver"
import type { KeilBuildData } from "../shared/keilDriver"

const fileHash = (p: string) => sha(fs.readFileSync(p))

// 驱动进程的最近日志是全局状态。只从本工程、当前目标的归档记录取文字和诊断。
export function currentBuildLog(p: Project, record: Build | undefined, requested?: unknown) {
  if (!record || record.uid !== p.uid || record.root !== p.root || record.target !== p.active)
    throw Error("当前工程和目标还没有构建日志，请先编译")
  if (requested !== undefined && requested !== path.basename(record.logFile))
    throw Error("仅读取当前目标最近的构建记录，请省略日志路径")
  return { path: path.basename(record.logFile), text: record.log, diagnostics: record.issues }
}
const slash = (file: string) => file.replaceAll("\\", "/")
const same = (a: string, b: string) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
type OutputTarget = Pick<Target, "backend" | "stem" | "binaryDir" | "listingDir">
const allTargets = (p: Project) => [...p.targets, ...(p.hiddenTargets ?? [])]
export const ac5Version = "V5.06 update 7 (build 960)"
const armcc = (uv4: string) =>
  needed(path.resolve(path.dirname(uv4), "../ARM/ARMCC/bin/armcc.exe"), ac5Version)
function artifactName(t: OutputTarget) {
  if (/[\\/:*?"<>|]/.test(t.stem) || !t.stem || t.stem === "..") throw Error("工程产物名无效")
  return t.stem.replace(/\.(elf|axf)$/i, "")
}
export function current(p: Project) {
  const selected = p.targets.find((t) => t.id === p.active)
  if (!selected) throw Error("请先选择工具链和目标")
  return selected
}
// IDE 和 Agent 共用构建输入核对，各自决定何时确认。普通源码修改不改变授权。
export function trustKey(p: Project): string {
  const target = current(p)
  const files = new Set(p.buildInputs ?? [])
  const related = p.targets.filter(t => t.backend === target.backend)
  for (const t of related) {
    files.add(t.project)
    if (t.linker) files.add(t.linker)
    if (t.options?.script) files.add(t.options.script)
  }
  for (const file of p.files) {
    if (/\.(?:json|py|cfg|ld|icf|ambaiproj)$/i.test(file)) files.add(file)
  }
  const inputs = [...files].sort().map((file) => [file, fileHash(safe(p.root, file))])
  return "agent/buildTrust/" + sha(JSON.stringify([p.uid, p.root, target, related, inputs]))
}
async function inspectBuild(w: Worker, p: Project, signal: AbortSignal) {
  const latest = await w.run<Project>("inspect", { entry: p.entry }, signal)
  if (
    latest.uid !== p.uid ||
    latest.root !== p.root ||
    !isDeepStrictEqual(latest.product, p.product) ||
    !isDeepStrictEqual(latest.hiddenTargets ?? [], p.hiddenTargets ?? []) ||
    !isDeepStrictEqual(latest.targets.find((o) => o.id === p.active), current(p))
  )
    throw Error(tr("配置已变化，请刷新工程并核对目标", "Configuration changed. Refresh the project and check the target."))
  return { ...latest, active: p.active }
}
export async function buildKey(w: Worker, p: Project, signal: AbortSignal) {
  // 重新列举输入，覆盖打开工程后新增或删除的脚本。仅向 IDE 返回核对结果。
  const latest = await inspectBuild(w, p, signal)
  if (!isDeepStrictEqual(productOrder(p), productOrder(latest))) throw Error("固件配置变化，请刷新工程")
  return trustKey(latest)
}
export function diagnostics(log: string, p: Project, cwd: string): Diagnostic[] {
  const list: Diagnostic[] = []
  for (const line of log.split(/\r?\n/)) {
    const m =
      /^\s*"?(.+?)"?\((\d+)(?:,(\d+))?\)\s*:\s*(.*)$/i.exec(line) ||
      /^\s*"(.+?)",\s*line\s+(\d+)(?:,\s*column\s+(\d+))?\s*:\s*(.*)$/i.exec(line) ||
      /^\s*(.+?):(\d+)(?::(\d+))?:\s*((?:fatal error|warning|error|note):.*)$/i.exec(line)
    if (!m) continue
    const rel = slash(path.relative(p.root, path.resolve(cwd, m[1])))
    let file = p.files.find((f) => f.toLowerCase() === rel.toLowerCase())
    if (!file) {
      const options = p.files.filter(
        (f) => path.basename(f).toLowerCase() === path.basename(m[1]).toLowerCase()
      )
      if (options.length === 1) file = options[0]
    }
    if (file) list.push({ file, line: Number(m[2]), column: Number(m[3]) || 1, text: m[4], rawLine: line })
  }
  return list
}
export function splitCommand(s: string) {
  const tokens: string[] = []
  let token = "",
    quoted = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === "\\" && s[i + 1] === '"') {
      token += '"'
      i++
    } else if (ch === '"') quoted = !quoted
    else if (/\s/.test(ch) && !quoted) {
      if (token) tokens.push(token)
      token = ""
    } else token += ch
  }
  if (quoted) throw Error("无法解析编译参数的引号")
  if (token) tokens.push(token)
  return tokens
}
export function keilEntries(p: Project, t: Target) {
  const cwd = path.dirname(safe(p.root, t.project))
  const prefix = path.parse(t.project).name + "_" + t.name
  const dep = safe(p.root, path.join(t.binaryDir, prefix + ".dep"))
  if (!fs.existsSync(dep)) throw Error("未找到当前目标的 .dep，请先完成一次构建")
  const content = decodeLog(fs.readFileSync(dep))
  if (!content.includes("Target '" + t.name + "'") || !content.includes("ARMCC"))
    throw Error("编译上下文不匹配，请重新构建")
  return [...content.matchAll(/^F \((.+?)\)\(0x[0-9a-f]+\)\(([\s\S]*?)\)\s*(?=\r?\n[IF] |\s*$)/gim)].map(
    (m) => ({
      file: path.resolve(cwd, m[1]),
      directory: cwd,
      args: splitCommand(m[2])
    })
  )
}
export function binaryFiles(p: Project, t: OutputTarget) {
  const dir = safe(p.root, t.binaryDir),
    stem = artifactName(t)
  return [".axf", ".hex", ".bin", ".map"].map((ext) => {
    const file = path.join(dir, stem + ext)
    return ext === ".map" && !fs.existsSync(file) ? path.join(safe(p.root, t.listingDir), stem + ext) : file
  })
}
function collect(p: Project, t: Target, select?: (file: string) => boolean): Artifact[] {
  const all = binaryFiles(p, t)
  if (!fs.existsSync(all[0]) || !fs.statSync(all[0]).size)
    throw Error("未找到有效输出 " + all[0] + "，未登记固件")
  return all
    .filter((f) => fs.existsSync(f) && (!select || select(f)))
    .map((f) => {
      const file = slash(path.relative(p.root, f))
      const full = safe(p.root, file)
      return { file, bytes: fs.statSync(full).size, hash: fileHash(full) }
    })
}
export function validateTarget(p: Project, t: Target, action?: BuildAction) {
  const bin = safe(p.root, t.binaryDir)
  if (p.product?.schema === 2) {
    // 只保护工程根下的正式交付目录，允许工具链自己的 build/Release。
    const release = path.join(p.root, "Release")
    if ([bin, safe(p.root, t.listingDir), safe(p.root, t.project)].some((file) => inside(release, file)))
      throw Error(
        tr(
          "Release 仅供正式交付，请将工程、构建和列表输出移至其他目录。",
          "Release is reserved for delivery. Move the project, build and listing files outside Release."
        )
      )
  }
  const expected = binaryFiles(p, t).slice(0, 3)
  for (const other of allTargets(p)) {
    if (other.id === t.id) continue
    if (action === "clean" && other.project === t.project)
      throw Error("µVision 清理会涉及其他目标，已阻止。请在原生工程中指定范围")
    if (
      binaryFiles(p, other)
        .slice(0, 3)
        .some((f) => expected.some((k) => same(k, f)))
    )
      throw Error("两个目标共用同一固件路径，请先分开输出目录：" + other.label)
  }
  if (t.backend !== "AC5" || !t.toolVersion?.startsWith("5060960::" + ac5Version + "::"))
    throw Error(tr("请选择 ", "Select ") + ac5Version)
  if (t.linker && !fs.existsSync(safe(p.root, t.linker))) throw Error("缺少分散加载文件 " + t.linker)
}
export function sourceHash(w: Worker, p: Project, signal?: AbortSignal) {
  return w.run<string>(
    "fingerprint",
    {
      root: p.root,
      outputs: [],
      // 显式引用的原生工程、链接文件和编译输入不随输出目录排除。
      inputs: p.targets.flatMap((t) => [t.project, t.linker, t.options?.script]).filter(Boolean),
      sources: p.targets.flatMap((t) => t.groups.flatMap((g) => g.files.concat(g.componentFiles ?? [])))
    },
    signal
  )
}
export function configHash(p: Project, t: Target, exe: string) {
  const config: unknown[] = [t, fileHash(safe(p.root, t.project)), exe, fs.statSync(exe).mtimeMs]
  if (p.product?.schema === 2) {
    config.push(p.product, p.hiddenTargets ?? [])
    if (t.backend === "AC5") config.push(fileHash(armcc(exe)))
  }
  return sha(JSON.stringify(config))
}
// µVision 可以另选已注册的编译器。先核实单编译入口，再用本次 µVision 日志复核实际调用。
export function checkKeilLog(log: string, compiler: string) {
  const lines = log.split(/\r?\n/).filter((line) => /^\s*\*{3} Using Compiler\b/i.test(line))
  const banner = lines[0]?.trim().match(/^\*{3} Using Compiler '([^']+)', folder: '(.+)'$/)
  if (
    lines.length !== 1 ||
    !banner ||
    banner[1] !== ac5Version ||
    !path.isAbsolute(banner[2]) ||
    !same(banner[2], path.dirname(compiler))
  )
    throw Error(
      tr(
        "无法从本次 µVision 日志确认编译器版本和目录，请核对 ",
        "Could not confirm the compiler and folder in this µVision log. Check "
      ) +
        ac5Version +
        " · " +
        path.dirname(compiler)
    )
}
export async function checkArmcc(compiler: string, signal: AbortSignal) {
  const result = await execute(compiler, ["--vsn"], path.dirname(compiler), { signal, timeout: 10000 })
  const output = result.text + "\n" + result.err
  const components = output.split(/\r?\n/).filter((line) => line.startsWith("Component:"))
  if (
    result.code !== 0 ||
    components.length !== 1 ||
    components[0].trim() !== "Component: ARM Compiler " + ac5Version.slice(1) ||
    !/^Tool: armcc\b/m.test(output)
  )
    throw Error(
      tr("无法确认 armcc 版本，请检查 ", "Could not verify armcc. Check ") + compiler + " · " + ac5Version
    )
  return components[0]
}
export async function validateBuild(w: Worker, p: Project, b: Build | undefined) {
  const t = current(p)
  validateTarget(p, t)
  if (!b || b.root !== p.root || b.uid !== p.uid || !b.passed || b.target !== t.id || b.outputs.length === 0)
    throw Error("没有当前目标的成功构建记录，请先构建")
  const tool = needed(w.tools.uv4, "Keil UV4")
  if (configHash(p, t, tool) !== b.config || (await sourceHash(w, p)) !== b.source)
    throw Error("工程、工具或源文件已变更，请重新构建")
  const files = collect(p, t, (file) => b.outputs.some((o) => same(file, safe(p.root, o.file))))
  if (JSON.stringify(files) !== JSON.stringify(b.outputs)) throw Error("产物与构建记录不符，禁止使用旧固件")
  if (!same(binaryFiles(p, t)[0], safe(p.root, files[0].file))) throw Error("主产物与目标路径不符")
  armImage(fs.readFileSync(safe(p.root, files[0].file)), t.flashOrigin, t.flashLength)
  return safe(p.root, files[0].file)
}
function stamp(file: string) {
  if (!fs.existsSync(file)) return ""
  const stat = fs.statSync(file, { bigint: true })
  return [stat.ino, stat.mtimeNs, stat.ctimeNs, stat.size].join("/")
}
export interface Job {
  p: Project
  worker: Worker
  signal: AbortSignal
  dir: string
  emit: (line: string) => void
  previous?: Build
  trustedKey?: string
  /** Keil 驱动端口：构建/清理/烧录统一经 keilDriver 单入口。 */
  driver: KeilBuildPort
}
function readUv4Log(logPath: string, fallback: string) {
  try {
    if (fs.existsSync(logPath)) return decodeLog(fs.readFileSync(logPath)).trimEnd()
  } catch {
    // 读取失败时退回 sidecar 返回的日志尾部
  }
  return fallback
}
export async function build(job: Job, action: BuildAction, file?: string): Promise<Build> {
  const { p, worker: w, signal, dir, emit, previous, driver } = job
  const t = current(p),
    start = Date.now(),
    id = randomUUID()
  const cwd = path.dirname(safe(p.root, t.project))
  const logFile = path.join(ensure(path.join(dir, "logs")), id + ".log")
  const tool = w.tools.uv4
  const record: Build = {
    id,
    time: new Date().toISOString(),
    target: t.id,
    root: p.root,
    uid: p.uid,
    generation: p.token,
    action,
    passed: false,
    cancelled: false,
    tool,
    config: "",
    source: "",
    outputs: [],
    issues: [],
    log: "",
    logFile,
    warnings: 0,
    duration: 0
  }
  const print = (line: string) => {
    record.log += line + "\n"
    emit(line)
  }
  const checkInputs = async () => {
    const latest = await inspectBuild(w, p, signal)
    if (job.trustedKey !== undefined && trustKey(latest) !== job.trustedKey)
      throw Error(tr("构建输入已变化，请重新确认后再执行。", "Build inputs changed. Confirm the build again."))
  }
  try {
    print([t.backend, t.label, t.project, action].join("  ·  "))
    if (action === "translate") throw Error("单文件编译已移除，请使用 Keil 构建目标")
    if (file) throw Error("不再支持单文件编译参数")
    validateTarget(p, t, action)
    needed(tool, "Keil UV4")
    const files = binaryFiles(p, t)
    const before = files.map((f) => stamp(safe(p.root, path.relative(p.root, f))))
    await checkInputs()
    // 工程可在编译前后运行外部命令。不能把普通构建授权扩展到脚本内的下载或擦除。
    if (t.hooks?.length && action !== "clean") {
      if (t.hooks.some(h => /(?:\b(?:flash|erase|download|programmer|pyocd|openocd)\b|\buv4(?:\.exe)?["']?\s+[/-]f\b)/i.test(h)))
        throw Error("构建附加命令可能操作硬件，请先分离下载、调试或擦除步骤。")
      const allowed = await requestConfirm({
        action: "project.build", risk: "project_write", irreversible: false, effectiveMode: "ask",
        reason: "核对项目自定义命令", details: { project: p.title, target: t.label,
          summary: "请核实这些自定义命令只用于软件构建，不连接设备、不下载或擦除固件。",
          details: t.hooks.join("\n") }
      })
      signal.throwIfAborted()
      if (!allowed) throw Error("未授权运行项目自定义命令")
      await checkInputs()
    }
    if (action !== "clean") print(await checkArmcc(armcc(tool), signal))
    if (action !== "clean" || p.product?.schema !== 2) record.config = configHash(p, t, tool)
    record.source = await sourceHash(w, p, signal)
    signal.throwIfAborted()
    const flag = action === "clean" ? "-c" : action === "rebuild" ? "-r" : "-b"
    const uv4Log = logFile + ".uv4"
    print("cwd: " + cwd)
    print("> " + [tool, flag, safe(p.root, t.project), "-t" + t.name, "-j0", "-o", uv4Log].join(" "))
    const result = await driver.build(
      {
        project: safe(p.root, t.project),
        target: t.name,
        action: action === "clean" ? "clean" : action === "rebuild" ? "rebuild" : "build",
        timeout: 15 * 60,
        logPath: uv4Log
      },
      signal
    )
    const data = (result.data ?? {}) as Partial<KeilBuildData>
    const exitCode = typeof data.exitCode === "number" ? data.exitCode : -1
    print("exit: " + exitCode)
    const text = readUv4Log(uv4Log, typeof data.logTail === "string" ? data.logTail : "")
    if (text) print(text)
    const outcome = uv4ExitOutcome("build", exitCode, data.timedOut === true)
    if (!fs.existsSync(uv4Log) && !result.ok)
      throw Error("µVision 未生成日志，请检查工程占用、Pack 或授权。" + (result.message || "返回码 " + exitCode))
    if (!result.ok || !outcome.passed)
      throw Error(
        result.message ||
          "µVision 构建未完成，返回码 " + exitCode
      )
    if (
      exitCode > 1 ||
      exitCode < 0 ||
      /\b[1-9]\d* Error\(s\)|Target not created|fatal error:|error: [A-Z]\d+/i.test(text)
    )
      throw Error("µVision 构建未完成，返回码 " + exitCode)
    if (action !== "clean" && !/0 Error\(s\)|up.to.date/i.test(text))
      throw Error("未取得明确的构建成功记录")
    if (action !== "clean") checkKeilLog(text, armcc(tool))
    signal.throwIfAborted()
    if (action === "build" || action === "rebuild") {
      if (p.product?.schema === 2 && configHash(p, t, tool) !== record.config)
        throw Error(
          tr(
            "构建期间工程或工具发生变化，未登记输出",
            "Project or tools changed during the build. Outputs were not registered."
          )
        )
      if (record.source !== (await sourceHash(w, p, signal))) throw Error("构建时源码发生变化，未登记输出")
      const reuse =
        previous?.passed &&
        previous.target === t.id &&
        previous.root === p.root &&
        previous.uid === p.uid &&
        previous.config === record.config &&
        previous.source === record.source
      const currentOutput = (f: string) =>
        stamp(f) !== before[files.indexOf(f)] ||
        !!(reuse && previous?.outputs.some((a) => same(safe(p.root, a.file), f) && a.hash === fileHash(f)))
      if (!fs.existsSync(files[0]) || !currentOutput(files[0]))
        throw Error("产物未更新且缺少匹配记录。请核对后使用“工程 → 重新构建所有目标文件”。")
      const elf = fs.readFileSync(files[0])
      armImage(elf)
      record.outputs = collect(p, t, (f) => {
        if (f === files[0]) return true
        if (!currentOutput(f)) {
          print(tr("未登记本次未更新的附加产物 ", "Skipped an unchanged optional output ") + f)
          return false
        }
        if (f === files[1] && t.flashOrigin != null && t.flashLength != null) {
          try {
            hexRange(fs.readFileSync(f, "utf8"), t.flashOrigin, t.flashLength, elf)
          } catch (e) {
            print(
              tr("HEX 核对失败，已禁用下载 · ", "HEX verification failed. Download is disabled. ") + String(e)
            )
            return false
          }
        }
        return true
      })
      print(record.outputs.map((a) => a.file + "  (" + a.bytes + " B)").join("\n"))
    }
    record.passed = true
  } catch (e) {
    record.cancelled = signal.aborted
    record.outputs = []
    print(record.cancelled ? tr("已取消", "Cancelled") : String(e))
  }
  record.issues = diagnostics(record.log, p, cwd)
  record.warnings = (record.log.match(/\bwarning\s*:/gi) || []).length
  record.duration = Date.now() - start
  print(
    (record.passed ? tr("通过", "Passed") : tr("未通过", "Failed")) +
      " · " +
      record.warnings +
      tr(" 条警告 · ", " Warning(s) · ") +
      (record.duration / 1000).toFixed(2) +
      " s"
  )
  atomic(logFile, record.log)
  return record
}
