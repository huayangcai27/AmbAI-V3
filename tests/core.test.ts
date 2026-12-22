import { beforeEach, describe, it, expect } from "vitest"
import path from "node:path"
import fs from "node:fs"
import { randomUUID } from "node:crypto"
import iconv from "iconv-lite"
import { isWatch } from "../src/shared/registers"
import { readFile, saveFile, atomic, safe, ensure, sha, encodeText } from "../src/main/files"
import { requireReplay, plan, runReport } from "../src/main/reports"
import { hexRange, armImage } from "../src/main/firmware"
import { acquire, usingResource } from "../src/main/resources"
import { diagnostics, splitCommand, validateTarget } from "../src/main/build"
import { eligible, repositoryUrl } from "../src/main/svn"
import { detect, execute, Worker } from "../src/main/tools"
import { Store } from "../src/main/store"
import { Reviews, partsOf, response } from "../src/main/review"
import { merge } from "../src/shared/review"
import { fromTarget, saveBlueprint, context } from "../src/main/blueprint"
import type { Project, Report, Build, Target } from "../src/shared/types"
const dir = ensure(path.resolve(process.env.AMBAI_TEST_DIR || "out/test/core"))
let p: Project
beforeEach(() => {
  const root = fs.mkdtempSync(path.join(dir, "case-"))
  p = {
    root,
    entry: root,
    uid: randomUUID(),
    file: ".",
    title: "示例",
    token: randomUUID(),
    active: "a",
    targets: [],
    files: ["主 文件.c"],
    issues: []
  }
})
it("restricts Watch to reads", () => {
  for (const name of ["count", "$pc", "a->ptr[12].data", "t[0xA]"]) expect(isWatch(name)).toBe(true)
  for (const name of ["--count", "count--", "f()", "*=3", "a[b--]", "a-1", "a ->noop", "a=3", "1++"])
    expect(isWatch(name)).toBe(false)
})
it("binds confirmed facts to a target and refuses cross-target, unconfirmed and conflicting MCU facts", () => {
  const t = { id: "one", project: "demo.uvprojx", device: "AT32F423CCT7" } as Target
  const bp = fromTarget(t)
  expect(() => context(bp, t)).toThrow(/确认/)
  const draft = structuredClone(bp)
  draft.facts.mcu.confirmed = true
  draft.facts.pins.value = "not shared"
  const saved = saveBlueprint(bp, draft)
  expect(saved.facts.mcu.time).not.toBe("")
  expect(context(saved, t)).toContain("AT32F423CCT7")
  expect(context(saved, t)).not.toContain("not shared")
  expect(() => context(saved, { ...t, id: "two" })).toThrow()
  expect(() => context(saved, { ...t, device: "another" })).toThrow()
})
describe("review approvals", () => {
  it("splits edits without moving the original line and parses only CLI final messages", () => {
    const data = partsOf("a\r\nb\r\nc\r\n", "x\nb\ny\n")
    expect(data.count).toBe(2)
    expect(merge(data.parts, [1])).toBe("a\nb\ny\n")
    expect(
      response(
        [
          JSON.stringify({ type: "thread.started", thread_id: "u" }),
          JSON.stringify({
            type: "item.completed",
            item: { type: "agent_message", id: "i", text: "\x60\x60\x60c\nint i;\n\x60\x60\x60" }
          })
        ].join("\n")
      )
    ).toMatchObject({ message: "int i;\n", thread: "u", item: "i" })
    expect(() => response('{"type":"turn.failed"}')).toThrow()
  })
  it("preserves source bytes even after a GBK to ASCII edit and rejects another target or stale undo", async () => {
    const store = new Store(path.join(p.root, "internal")),
      w = new Worker(process.cwd(), detect())
    try {
      p.targets = [{ id: "a" } as Target]
      const file = p.files[0],
        name = safe(p.root, file)
      const original = iconv.encode("/* 中文 */\r\nint v;\r\n", "cp936")
      atomic(name, original)
      const account = new Reviews(store, p)
      const r = await account.propose(
        { file, instruction: "修改注释", digest: sha(original), local: "/* comment */\nint v;\n" },
        w,
        new AbortController().signal,
        async () => {
          throw Error("Unexpected CLI")
        }
      )
      expect(() => new Reviews(store, { ...p, active: "x" }).read(r.id)).toThrow()
      expect(new Reviews(store, { ...p, root: p.root + "2" }).all()).toEqual([])
      expect(() => account.apply({ id: r.id, selected: [7], action: "save" })).toThrow()
      const saved = account.apply({ id: r.id, selected: [0], action: "save" }).saved!
      expect(saved.encoding).toBe("UTF-8")
      expect(() => account.apply({ id: r.id, selected: [0], action: "save" })).toThrow()
      await expect(
        account.undo(r.id, async () => {
          atomic(name, "manual")
        })
      ).rejects.toThrow(/磁盘/)
      expect(fs.readFileSync(name, "utf8")).toBe("manual")
      atomic(name, saved.text)
      await account.undo(r.id, async () => {})
      expect(fs.readFileSync(name)).toEqual(original)
      expect(account.read(r.id).status).toBe("reverted")
    } finally {
      store.close()
    }
  })
})
describe("byte-preserving edits", () => {
  it.each(["GBK", "UTF-8", "UTF-8 BOM"])("%s CRLF, verified backup, conflict", (encoding) => {
    const file = p.files[0],
      name = safe(p.root, file)
    const text = "/* 中文 */\r\nint n = 4;\r\n"
    const original =
      encoding === "GBK"
        ? iconv.encode(text, "cp936")
        : Buffer.from((encoding.endsWith("BOM") ? "\ufeff" : "") + text)
    atomic(name, original)
    const f = readFile(p, file)
    const backups = path.join(p.root, "backup")
    expect(f.encoding).toBe(encoding)
    expect(f.text).toBe(text)
    expect(saveFile(p, backups, file, f.digest, text.replaceAll("\r", "")).digest).toBe(sha(original))
    expect(fs.existsSync(backups)).toBe(false)
    const saved = saveFile(p, backups, file, f.digest, text.replace("4", "5").replaceAll("\r", ""))
    expect(saved.text).toBe(text.replace("4", "5"))
    expect(saved.encoding).toBe(encoding)
    expect(fs.readFileSync(path.join(backups, fs.readdirSync(backups)[0], file))).toEqual(original)
    expect(() => saveFile(p, backups, file, f.digest, text)).toThrow(/外部修改/)
    expect(readFile(p, file).digest).toBe(saved.digest)
    if (encoding === "GBK") expect(() => encodeText(f, "✅")).toThrow(/GBK/)
  })
  it("blocks mixed eol changes, respects BOM and disallows path escape", () => {
    const file = p.files[0]
    atomic(safe(p.root, file), "a\r\nb\n")
    expect(() => encodeText(readFile(p, file), "x")).toThrow(/混合/)
    for (const f of ["../test", "/test", "x:outside", "C:\\test"]) expect(() => safe(p.root, f)).toThrow()
  })
})
describe("build and test identity", () => {
  it("separates name collisions and includes ARMCC diagnostic syntax", () => {
    const t = {
      id: "a",
      name: "app",
      backend: "GCC",
      stem: "test",
      binaryDir: "bin",
      listingDir: "bin"
    } as Target
    p.targets = [t, { ...t, id: "b", backend: "AC6" }]
    expect(() => validateTarget(p, t)).toThrow(/共用/)
    expect(splitCommand('-I "foo bar" -DNAME=5')).toEqual(["-I", "foo bar", "-DNAME=5"])
    expect(diagnostics('"主 文件.c", line 7: Warning: #1296-D: extended', p, p.root)[0]).toMatchObject({
      file: p.files[0],
      line: 7
    })
  })
  it("requires matching source, project, test and firmware", () => {
    const b = { id: "build1", passed: true, config: "abc", source: "s", outputs: [{ hash: "123" }] } as Build
    const r = {
      type: "replay",
      passed: true,
      cases: [{ ok: true }],
      target: p.active,
      uid: p.uid,
      source: "s",
      root: p.root,
      buildId: b.id,
      firmwareHash: "123",
      config: "abc"
    } as Report
    expect(() => requireReplay(p, "s", r, b)).not.toThrow()
    for (const patch of [
      { source: "changed" },
      { root: "other" },
      { target: "old" },
      { uid: "other" },
      { buildId: "bad" },
      { firmwareHash: "stale" },
      { type: "bench" as const },
      { passed: false },
      { cases: [] }
    ]) {
      expect(() => requireReplay(p, "s", { ...r, ...patch }, b)).toThrow()
    }
    expect(() => requireReplay(p, "s", r, { ...b, passed: false })).toThrow()
  })
  it("isolates record, tool target and unsaved draft histories", () => {
    const db = new Store(p.root)
    try {
      db.journal(p, p.files[0], "abc", "draft")
      db.record(p, "build", { id: "x", action: "build", passed: true } as Build)
      db.record(p, "build", { id: "y", action: "translate", passed: false } as Build)
      expect(db.lastBuild(p)?.passed).toBe(false)
      for (const other of [
        { ...p, active: "b" },
        { ...p, root: "other" },
        { ...p, uid: "2" }
      ]) {
        expect(db.lastBuild(other)).toBe(undefined)
        expect(db.recover(other)).toEqual([])
      }
      expect(db.recover(p)[0].draft).toBe("draft")
    } finally {
      db.close()
    }
  })
  it("preflight must reject missing serial, model or procedure", () => {
    const valid = {
      port: "COM6",
      baud: 9600,
      unit: 1,
      address: 0x501a,
      expected: 0,
      times: 2,
      timeout: 500,
      device: "本地替身",
      procedure: "离线 v1",
      firmware: ""
    }
    expect(plan.safeParse(valid).success).toBe(true)
    for (const v of [
      { port: "" },
      { port: "COM0" },
      { device: " " },
      { procedure: "" },
      { unit: 0 },
      { times: 0 },
      { address: -1 },
      { timeout: 2 }
    ]) {
      expect(plan.safeParse({ ...valid, ...v }).success).toBe(false)
    }
  })
})
describe("hardware boundaries without devices", () => {
  it("validates HEX checksums, address, EOF, overlap and ELF bytes", () => {
    const h = [":020000040800F2", ":0400000001020304F2", ":00000001FF"].join("\n")
    const elf = Buffer.alloc(88)
    elf.writeUInt32BE(0x7f454c46)
    elf[4] = elf[5] = 1
    elf.writeUInt16LE(2, 16)
    elf.writeUInt16LE(40, 18)
    elf.writeUInt32LE(52, 28)
    elf.writeUInt16LE(32, 42)
    elf.writeUInt16LE(1, 44)
    elf.writeUInt32LE(1, 52)
    elf.writeUInt32LE(84, 56)
    elf.writeUInt32LE(0x8000000, 64)
    elf.writeUInt32LE(4, 68)
    elf.writeUInt32LE(4, 72)
    elf.writeUInt32BE(0x01020304, 84)
    expect(hexRange(h, 0x8000000, 64, elf)).toEqual({ start: 0x8000000, end: 0x8000003, count: 4 })
    expect(() => hexRange(h, 0x8000004, 64)).toThrow()
    for (const bad of [
      h.replace("04F2\n", "04F1\n"),
      h.slice(0, -12),
      h.replace(":00000001", ":0400000001020304F2\n:00000001")
    ])
      expect(() => hexRange(bad, 0x8000000, 64)).toThrow()
    elf[87] = 42
    expect(() => hexRange(h, 0x8000000, 64, elf)).toThrow(/不一致/)
    expect(() => armImage(elf.subarray(0, 68))).toThrow()
  })
  it("accepts only proven zero alignment gaps in a sparse objcopy HEX", () => {
    const elf = Buffer.alloc(216)
    elf.writeUInt32BE(0x7f454c46)
    elf[4] = elf[5] = 1
    elf.writeUInt16LE(2, 16)
    elf.writeUInt16LE(40, 18)
    elf.writeUInt32LE(52, 28)
    elf.writeUInt32LE(96, 32)
    elf.writeUInt16LE(32, 42)
    elf.writeUInt16LE(1, 44)
    elf.writeUInt16LE(40, 46)
    elf.writeUInt16LE(3, 48)
    elf.writeUInt32LE(1, 52)
    elf.writeUInt32LE(84, 56)
    elf.writeUInt32LE(0x8000000, 60)
    elf.writeUInt32LE(0x8000000, 64)
    elf.writeUInt32LE(12, 68)
    elf.writeUInt32LE(12, 72)
    elf.writeUInt32BE(0x01020304, 84)
    elf.writeUInt32BE(0x05060708, 92)
    for (const i of [0, 1]) {
      const sh = 136 + 40 * i
      elf.writeUInt32LE(1, sh + 4)
      elf.writeUInt32LE(2, sh + 8)
      elf.writeUInt32LE(0x8000000 + 8 * i, sh + 12)
      elf.writeUInt32LE(84 + 8 * i, sh + 16)
      elf.writeUInt32LE(4, sh + 20)
      elf.writeUInt32LE(i ? 8 : 4, sh + 32)
    }
    const sparse = ":020000040800F2\n:0400000001020304F2\n:0400080005060708DA\n:00000001FF"
    const check = (data: string) => hexRange(data, 0x8000000, 64, elf)
    expect(check(sparse)).toMatchObject({ start: 0x8000000, end: 0x800000b, count: 8 })
    expect(check(":020000040800F2\n:0C000000010203040000000005060708D0\n:00000001FF").count).toBe(12)
    expect(() => check(sparse.replace(":0400000001020304F2", ":03000000010203F7"))).toThrow(/长度不同/)
    expect(() => check(sparse.replace(":0400080005060708DA", ":0400040005060708DE"))).toThrow(/不一致/)
    elf[88] = 1
    expect(() => check(sparse)).toThrow(/空隙/)
    elf[88] = 0
    elf.writeUInt32LE(4, 176 + 32)
    expect(() => check(sparse)).toThrow(/空隙/)
    elf.writeUInt32LE(8, 176 + 32)
    elf.writeUInt32LE(0x800000c, 176 + 12)
    expect(() => check(sparse)).toThrow(/映射/)
  })
  it("reports conflict and releases after task failure", async () => {
    const key = "temporary " + randomUUID()
    const release = await acquire(key, p)
    try {
      await expect(acquire(key, p)).rejects.toThrow(/占用/)
    } finally {
      await release()
    }
    await expect(
      usingResource(key, p, async () => {
        throw Error("test")
      })
    ).rejects.toThrow("test")
    await expect(usingResource(key, p, async () => 1)).resolves.toBe(1)
  })
  it("retains partial, blocked and repeat bench results without reaching any COM device", async () => {
    const store = new Store(path.join(p.root, "profile"))
    p.targets = [
      {
        id: p.active,
        backend: "AC6",
        label: "fixture",
        groups: [],
        name: "test",
        project: "demo.uvprojx",
        device: "demo",
        pack: "",
        cpu: "",
        toolVersion: "",
        hooks: [],
        issues: [],
        binaryDir: "out",
        listingDir: "out",
        stem: "test",
        linker: "",
        defines: [],
        includes: []
      }
    ]
    const args = {
      port: "COM999",
      unit: 1,
      address: 0x501a,
      expected: 0,
      times: 3,
      timeout: 200,
      baud: 9600,
      device: "模拟响应",
      procedure: "F1",
      firmware: "test"
    }
    const c = new AbortController()
    const row = { name: "fixture", input: "request", expected: "zero", actual: "zero", ok: true, elapsedMs: 1 }
    let count = 0
    const fake = {
      run: async (op: string, _params: unknown, signal: AbortSignal, progress?: (value: unknown) => void) => {
        if (op === "fingerprint") return "source"
        if (op === "replay") return { type: "replay", passed: true, cases: [row], plan: "test" }
        if (op !== "bench") throw Error("unexpected call " + op)
        count++
        if (count === 1) {
          progress?.(row)
          c.abort()
          signal.throwIfAborted()
        }
        return { type: "bench", passed: true, cases: [row, row, row], plan: "RTU-03-v1", notRun: 0 }
      }
    } as unknown as Worker
    const run = (signal: AbortSignal) =>
      runReport(
        fake,
        store,
        p,
        "bench",
        args,
        signal,
        async () => {},
        () => {}
      )
    const valid = new AbortController().signal
    try {
      await runReport(
        fake,
        store,
        p,
        "replay",
        {},
        valid,
        async () => {},
        () => {}
      )
      const cancelled = await run(c.signal)
      expect(cancelled).toMatchObject({ passed: false, status: "cancelled", notRun: 2, cases: [row] })
      const release = await acquire("Serial " + args.port, p)
      try {
        const blocked = await run(valid)
        expect(blocked).toMatchObject({ passed: false, status: "blocked", notRun: 3, cases: [] })
        expect(blocked.scope).toContain("占用")
        expect(count).toBe(1)
      } finally {
        await release()
      }
      const ok = await run(valid)
      expect(ok).toMatchObject({ passed: true, status: "pass", notRun: 0, binding: "unverified" })
      expect(store.history<Report>(p, "test").map((r) => r.status)).toEqual([
        "pass",
        "blocked",
        "cancelled",
        "pass"
      ])
      expect(JSON.parse(fs.readFileSync(cancelled.file, "utf8")).status).toBe("cancelled")
    } finally {
      store.close()
    }
  })
  it("cancel terminates owned process", async () => {
    const c = new AbortController()
    const running = execute(process.execPath, ["-e", "setTimeout(()=>{},9000)"], p.root, {
      signal: c.signal,
      timeout: 4000
    })
    setTimeout(() => c.abort(), 80)
    await expect(running).rejects.toThrow(/已取消/)
  })
  it("replay and project analysis run through worker without hardware drivers", async () => {
    const worker = new Worker(process.cwd(), { ...detect() })
    const r = await worker.run<Report>("replay", {})
    expect(r.passed).toBe(true)
    expect(r.cases).toHaveLength(8)
    const p = await worker.run<Project>("inspect", { entry: path.resolve("samples/DualTarget") })
    expect(p.targets).toHaveLength(0)
    expect(p.hiddenTargets?.map(t => t.backend).sort()).toEqual(["AC6", "GCC"])
  })
})
describe("SVN scoping", () => {
  it("keeps project sources apart from secrets, caches and administrative data", () => {
    for (const f of ["src/主程序.c", "test.uvprojx", "App/firmware.sct", "readme.md"])
      expect(eligible(f)).toBe(true)
    for (const f of [
      "../src/file.c",
      "docs/.env",
      "src/token.json",
      ".svn/metadata.txt",
      ".ambai/ai.json",
      "credentials.json",
      "CON.c",
      "build/fw.elf",
      "auth.json",
      "local-data/settings.json"
    ])
      expect(eligible(f)).toBe(false)
    for (const v of [
      "file:///D:/repo",
      "https://account@localhost/svn",
      "https://server/svn?token=demo",
      "not-a-url"
    ])
      expect(() => repositoryUrl(v)).toThrow()
  })
})
