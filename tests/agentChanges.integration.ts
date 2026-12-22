import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import iconv from "iconv-lite"
import { AgentChanges } from "../src/main/agentChanges"
import { ensure, readFile, sha } from "../src/main/files"
import { Store } from "../src/main/store"
import { Versions } from "../src/main/svn"
import { Worker, detect } from "../src/main/tools"
import type { Project } from "../src/shared/types"

const run = ensure(path.resolve(process.argv[2] || "out/test/agentChanges"))
const base = fs.mkdtempSync(path.join(run, "isolated-"))
const root = ensure(path.join(base, "示例 工程"))
const dir = ensure(path.join(base, "data"))
const store = new Store(dir)
const worker = new Worker(process.cwd(), detect())
const a = "src/主程序.c"
const b = "src/main.h"
const file = (name: string) => path.join(root, name)
const write = (name: string, data: string | Buffer) => {
  ensure(path.dirname(file(name)))
  fs.writeFileSync(file(name), data)
}
const gbk = iconv.encode("/* 中文注释 */\r\nint value = 1;\r\n", "cp936")
const bom = Buffer.from("\uFEFF#define LIMIT 12\n")
write(a, gbk)
write(b, bom)
write("credentials.json", "not for SVN or copy")
write(".ambai/settings.json", "{}")
write("Docs/temp/未确认.md", "manual")
write("config/local.ini", "personal")
const handoff = [
  "helper.cmd",
  "App/project/post.ps1",
  ".ambai/build/app/version-output.ps1",
  "Docs/产品图纸.SchDoc",
  "Release/4660_AMB500_AT32F423RCT7_234S_V100_APP.bin"
]
for (const name of handoff) write(name, "local-only")
write("README.md", "initial\n")
write("out-gcc/generated.c", "int generated;\n")
write("out-gcc/generated.ps1", "excluded")
write(
  "CMakePresets.json",
  JSON.stringify({
    version: 3,
    configurePresets: [
      { name: "gcc", binaryDir: "out-gcc" },
      { name: "other", binaryDir: "out-other" }
    ]
  })
)
const p = await worker.run<Project>("inspect", { entry: root })
assert.equal(p.targets.length, 2)
p.active = p.targets[0].id
const versions = new Versions(worker, store, p, async () => {
  throw Error("unexpected prompt")
})
const ctx = {
  dir,
  worker,
  store,
  signal: new AbortController().signal,
  sync: (files: string[]) => {
    synced.push(...files)
  },
  dirty: async (_files: string[]): Promise<string[]> => [],
  log: (message: string) => {
    messages.push(message)
  }
}
const synced: string[] = []
const messages: string[] = []
const agent = new AgentChanges(ctx)
const edits = [
  { file: a, before: readFile(p, a).text, after: "/* 中文注释 */\nint value = 2;\n" },
  { file: b, before: readFile(p, b).text, after: "#define LIMIT 14\n" }
]
try {
  await assert.rejects(agent.prepare({ ...p, active: "" }, edits, false), /目标/)
  await assert.rejects(agent.prepare(p, [...edits, edits[0]], false), /重复/)
  await assert.rejects(agent.prepare(p, [{ ...edits[0], file: "../bad.c" }], false), /保护/)
  await assert.rejects(agent.prepare(p, [{ ...edits[0], after: "/* ☃ */" }], false), /GBK/)
  await assert.rejects(agent.prepare(p, [{ ...edits[0], after: "" }], false), /清空/)
  await assert.rejects(
    agent.prepare(p, [{ file: "out-gcc/generated.c", before: "int generated;\n", after: "int y;\n" }], false),
    /保护/
  )
  await assert.rejects(agent.prepare({ ...p, readOnlyFiles: { [a]: true } }, edits, false), /只读/)
  const candidate = await agent.prepare(p, edits, false)
  assert.equal(candidate.phase, "prepared")
  assert.equal(fs.existsSync(versions.repo), false)
  const dirty = new AgentChanges({ ...ctx, dirty: async (files) => [files[0]] })
  await assert.rejects(dirty.apply(p, candidate), /草稿/)
  const other = { ...p, active: p.targets[1].id }
  store.journal(other, a, sha(gbk), "pending")
  await assert.rejects(agent.apply(p, candidate), /草稿/)
  store.journal(other, a)
  await assert.rejects(agent.apply(other, candidate), /目标已更换/)
  const incomplete = structuredClone(candidate)
  incomplete.changes.pop()
  await assert.rejects(agent.apply(p, incomplete), /候选清单/)
  const disabled = new AgentChanges({
    ...ctx,
    worker: new Worker(process.cwd(), { ...worker.tools, svn: "" })
  })
  await assert.rejects(disabled.apply(p, structuredClone(candidate)), /Subversion/)
  assert.deepEqual(fs.readFileSync(file(a)), gbk)
  assert.equal(fs.existsSync(versions.repo), false)
  console.log("PASS guards, unsaved IDE / other-target recovery, failed SVN leaves original untouched")

  await assert.rejects(disabled.prepare(p, edits, true), /Subversion/)
  assert.equal(fs.existsSync(versions.repo), false)
  const isolated = await agent.prepare(p, edits, true)
  assert.equal(isolated.baseline, "r1")
  await assert.rejects(agent.apply(p, isolated), /隔离验证未通过/)
  assert.ok(isolated.copy)
  assert.deepEqual(fs.readFileSync(file(a)), gbk)
  assert.deepEqual(
    fs.readFileSync(path.join(isolated.copy, a)),
    iconv.encode("/* 中文注释 */\r\nint value = 2;\r\n", "cp936")
  )
  for (const excluded of [
    "credentials.json",
    ".ambai/settings.json",
    "out-gcc/generated.c",
    "out-gcc/generated.ps1",
    "Docs/temp/未确认.md",
    "config/local.ini",
    ...handoff.filter(name => !p.buildInputs?.includes(name))
  ])
    assert.equal(fs.existsSync(path.join(isolated.copy, excluded)), false)
  write("README.md", "external\n")
  await assert.rejects(agent.apply(p, isolated), /原工程.*不一致/)
  write("README.md", "initial\n")
  fs.appendFileSync(path.join(isolated.copy, b), "unexpected\n")
  await assert.rejects(agent.apply(p, isolated), /副本.*变化/)
  assert.equal((await versions.status()).head, 1)
  console.log("PASS isolated candidate, excluded paths, stale original, changed copy")

  const approved = await agent.prepare(p, edits, true)
  approved.trial = { impact: "合成工程", summary: "模拟验证通过", ticket: "test" }
  await agent.apply(p, approved)
  const paths = (await versions.status()).snapshot!.files.map((e) => e.path)
  for (const file of handoff) assert.ok(paths.includes(file), file)
  assert.equal(paths.includes("out-gcc/generated.ps1"), false)
  assert.equal(approved.baseline, "r1")
  assert.equal(approved.phase, "applied")
  assert.equal(
    approved.changes.every((c) => c.result === c.expected),
    true
  )
  assert.deepEqual(synced, [file(a), file(b)])
  assert.equal(readFile(p, a).encoding, "GBK")
  assert.equal(readFile(p, a).eol, "CRLF")
  assert.equal(readFile(p, b).encoding, "UTF-8 BOM")
  const backup = path.join(store.folder(p), "backups")
  for (const [name, original] of [
    [a, gbk],
    [b, bom]
  ] as const) {
    const found = fs
      .readdirSync(backup)
      .map((d) => path.join(backup, d, name))
      .find((f) => fs.existsSync(f))
    assert.ok(found)
    assert.deepEqual(fs.readFileSync(found), original)
  }
  write("README.md", "manual during verification\n")
  await assert.rejects(agent.complete(p, approved), /混入/)
  assert.equal((await versions.status()).head, 1)
  write("README.md", "initial\n")
  await agent.complete(p, approved)
  assert.equal(approved.version, "r2")
  assert.equal((await versions.status()).changes.length, 0)
  await assert.rejects(agent.apply(p, approved), /重复/)
  console.log("PASS r1 before changes, byte-exact backups, UTF-8 BOM + GBK, mixed-delta refusal and r2")

  const restore = edits.map(({ file, before }) => ({ file, before: readFile(p, file).text, after: before }))
  const abort = new AbortController()
  const stopping = new AgentChanges({ ...ctx, signal: abort.signal, sync: () => abort.abort() })
  const partial = await stopping.prepare(p, restore, false)
  await assert.rejects(stopping.apply(p, partial), /abort/i)
  assert.equal(partial.baseline, "r2")
  assert.equal(partial.changes[0].result, sha(gbk))
  assert.equal(partial.changes[1].result, undefined)
  assert.deepEqual(fs.readFileSync(file(a)), gbk)
  assert.equal(readFile(p, b).text, edits[1].after)
  await assert.rejects(agent.apply(p, partial), /重复/)
  await assert.rejects(agent.complete(p, partial), /完整写入/)
  console.log("PASS unchanged baseline reuse, cancellation after first file, no repeated writes")

  const resume = await agent.prepare(p, [restore[1]], false)
  await agent.apply(p, resume)
  assert.equal(resume.baseline, "r3")
  assert.deepEqual(fs.readFileSync(file(b)), bom)
  const save = Versions.prototype.save
  let calls = 0
  try {
    Versions.prototype.save = async function (ticket, description) {
      calls++
      await save.call(this, ticket, description)
      throw Error("simulate lost acknowledgment")
    }
    await agent.complete(p, resume)
  } finally {
    Versions.prototype.save = save
  }
  assert.equal(calls, 1)
  assert.equal(resume.version, "r4")
  assert.equal((await versions.status()).head, 4)
  assert.ok(messages.some((m) => m.includes("重新查询")))
  console.log("PASS r3 pending state protected, r4 ambiguous commit checked without retry")

  const collision = new AgentChanges({ ...ctx, sync: () => write(b, "manual\n") })
  const pending = await collision.prepare(p, edits, false)
  await assert.rejects(collision.apply(p, pending), /原件已发生变化/)
  assert.ok(pending.changes[0].result)
  assert.equal(pending.changes[1].result, undefined)
  assert.equal(fs.readFileSync(file(b), "utf8"), "manual\n")
  assert.equal((await versions.status()).head, 4)
  console.log("PASS external second-file change during multi-file write preserved")
} finally {
  store.close()
}
