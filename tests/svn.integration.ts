import { strict as assert } from "node:assert"
import fs from "node:fs"
import path from "node:path"
import iconv from "iconv-lite"
import { pathToFileURL } from "node:url"
import { randomUUID } from "node:crypto"
import { Worker, detect, execute } from "../src/main/tools"
import { Store } from "../src/main/store"
import { Transaction, Versions, stageRelease, releaseManifest, repositoryUrl } from "../src/main/svn"
import { ensure, safe, sha } from "../src/main/files"
import type { Project } from "../src/shared/types"

const run = ensure(path.resolve(process.argv[2] || "out/test/svn"))
const base = fs.mkdtempSync(path.join(run, "isolated-"))
const root = ensure(path.join(base, "测试 SV N"))
const w = new Worker(process.cwd(), detect())
const svn = path.dirname(w.tools.svn)
const store = new Store(ensure(path.join(base, "data")))
const results: string[] = []
function pass(info: string) {
  console.log("PASS", info)
  results.push(info)
}
const file = "工程 1/测试 #1@% +/主程序.c"
const orig = iconv.encode("/* 版本一，原始字节 */\r\nint main(void){return 1;}\r\n", "cp936")
const write = (name: string, data: string | Buffer) => {
  const f = safe(root, name)
  ensure(path.dirname(f))
  fs.writeFileSync(f, data)
}
write(file, orig)
write("intro.md", "one")
write("credentials.json", "do not store")
write(".ambai/excluded.json", "excluded")
write(".svn/do-not-touch.txt", "old-metadata")
write("probe.uvprojx", "<Project/>")
const p = await w.run<Project>("inspect", { entry: root })
p.active = "demo"
p.token = randomUUID()
let approved = false
const v = new Versions(w, store, p, async () => {
  if (!approved) throw Error("cancel")
})
try {
  let s = await v.status()
  assert.equal(s.head, 0)
  assert.equal(s.currentCount, 3)
  assert.deepEqual(s.excluded, ["credentials.json"])
  assert.equal(fs.existsSync(s.repo), false)
  s = await v.save(s.digest, "首版")
  assert.equal(s.head, 1)
  assert.equal(s.changes.length, 0)
  pass("r1 · local FSFS, Chinese filenames and GBK")
  write(file, iconv.encode("/* 版本二 */\r\nint main(void){return 2;}\r\n", "cp936"))
  write("added.h", "/* added */")
  fs.unlinkSync(safe(root, "intro.md"))
  await assert.rejects(v.save(s.digest, "expired"), /已.*变化/)
  s = await v.status()
  assert.equal(s.changes.length, 3)
  assert.deepEqual(s.changes.map((d) => d.kind).sort(), ["A", "D", "M"])
  const diff = await v.diff(1, file, s.digest)
  assert.ok(diff.original.includes("版本一") && diff.candidate.includes("版本二"))
  s = await v.save(s.digest, "第二版 · 新增、修改、删除")
  assert.equal(s.head, 2)
  pass("r2 · changes, stale review rejected, byte-preserving diff")
  write(file, "int main(void){return 3;}\n")
  s = await v.status(1)
  const all = s.changes.map((c) => c.path)
  await assert.rejects(v.restore(s.digest, 1, all), /cancel/)
  assert.equal((await v.status()).head, 2)
  approved = true
  s = await v.status(1)
  await assert.rejects(v.restore(s.digest, 1, all, async () => {
    assert.equal((await v.status()).head, 3)
    throw Error("新草稿")
  }), /新草稿/)
  assert.equal(fs.readFileSync(safe(root, file), "utf8"), "int main(void){return 3;}\n")
  assert.equal(fs.existsSync(safe(root, "intro.md")), false)
  assert.equal(fs.readFileSync(safe(root, "added.h"), "utf8"), "/* added */")
  s = await v.status(1)
  await assert.rejects(v.restore(s.digest, 1, all, async () => {
    write("added.h", "/* newer */")
  }), /摘要不符/)
  assert.equal(fs.readFileSync(safe(root, "added.h"), "utf8"), "/* newer */")
  assert.equal(fs.existsSync(safe(root, "intro.md")), false)
  write("added.h", "/* added */")
  pass("late IDE draft and disk race after checkpoint blocked before restoration")
  s = await v.status(1)
  const change = await v.restore(s.digest, 1, all)
  assert.equal(change.backup, 3)
  assert.equal(change.restored, 3)
  assert.deepEqual(fs.readFileSync(safe(root, file)), orig)
  assert.equal(fs.readFileSync(safe(root, "intro.md"), "utf8"), "one")
  assert.equal(fs.existsSync(safe(root, "added.h")), false)
  assert.equal(fs.readFileSync(path.join(root, ".svn", "do-not-touch.txt"), "utf8"), "old-metadata")
  pass("cancel, pre-restore r3, full rollback to r1, metadata preserved")
  s = await v.status(3)
  const partial = await v.restore(s.digest, 3, [file])
  assert.equal(partial.restored, 1)
  assert.equal(fs.readFileSync(safe(root, file), "utf8"), "int main(void){return 3;}\n")
  assert.equal(fs.existsSync(safe(root, "added.h")), false)
  s = await v.status()
  assert.equal(s.head, 4)
  pass("partial roll-forward to r3, prior workspace preserved as r4")
  fs.unlinkSync(safe(root, file))
  s = await v.save((await v.status()).digest, "移除分组")
  write(file, orig)
  s = await v.save((await v.status()).digest, "重新加入同名分组")
  assert.equal(s.head, 6)
  assert.equal(s.changes.length, 0)
  assert.equal(s.snapshot?.files.find((e) => e.path === file)?.hash, sha(orig))
  pass("r5, r6 · remove last file in nested group and add back with original bytes")
  assert.throws(() => repositoryUrl("file:///D:/local"))
  assert.throws(() => repositoryUrl("https://example:password@localhost/svn/releases"))
  v.setUrl("https://svn.invalid/svn/releases")
  const preview = await v.preview({ rev: 1, version: "V1.0", includeBuild: false, notes: "归档演练" })
  assert.equal(preview.files.length, 3)
  approved = false
  await assert.rejects(v.publish(preview.digest), /cancel/)
  await assert.rejects(v.preview({ rev: 2, version: "../danger", includeBuild: false, notes: "no" }))
  pass("offline preview, native approval refusal, URL and version guards")
  // 使用第二个本地 file:/// 仓库执行与服务器相同的事务，不建立网络连接。
  const server = path.join(base, "offline-archive")
  assert.equal((await execute(path.join(svn, "svnadmin.exe"), ["create", server], base)).code, 0)
  const archive = async () => {
    const tx = new Transaction(w, path.join(base, "staging"))
    try {
      stageRelease(tx, preview, releaseManifest(preview), path.join(v.base, "exports", "r1", "source"), root)
      return await tx.commit(pathToFileURL(server).href, preview.notes)
    } finally {
      tx.cleanup()
    }
  }
  await archive()
  await assert.rejects(archive())
  const to = path.join(base, "returned")
  const exp = await execute(
    w.tools.svn,
    ["export", "-q", "--non-interactive", pathToFileURL(server).href + "/V1.0", to],
    base
  )
  assert.equal(exp.code, 0, exp.err)
  assert.equal(sha(fs.readFileSync(path.join(to, "source", file))), sha(orig))
  assert.equal(fs.existsSync(path.join(to, "source", "added.h")), false)
  assert.equal(JSON.parse(fs.readFileSync(path.join(to, "release.json"), "utf8")).revision, 1)
  assert.equal((await execute(path.join(svn, "svnlook.exe"), ["youngest", server], base)).text.trim(), "1")
  pass("second offline repository · release from r1 only, duplicate stopped, byte-exact export")
  for (const e of s.snapshot!.files) fs.unlinkSync(safe(root, e.path))
  s = await v.status(6)
  approved = true
  const afterLoss = await v.restore(
    s.digest,
    6,
    s.changes.map((d) => d.path)
  )
  assert.equal(afterLoss.backup, 7)
  assert.equal((await v.status(7)).snapshot?.files.length, 0)
  await assert.rejects(v.preview({ rev: 7, version: "V7.0", includeBuild: false, notes: "恢复点" }), /空归档/)
  await assert.rejects(v.preview({ rev: 1, version: "COM1", includeBuild: false, notes: "非法目录" }), /Windows/)
  assert.deepEqual(fs.readFileSync(safe(root, file)), orig)
  s = await v.save((await v.status()).digest, "确认恢复")
  assert.equal(s.head, 8)
  pass("all tracked files missing · checkpoint empty r7 and recover r6 to r8")
  await assert.rejects(v.backup(root), /之外/)
  const backup = await v.backup(ensure(path.join(base, "backup")))
  assert.equal(backup.rev, 8)
  const restoredStore = new Store(ensure(path.join(base, "fresh-profile")))
  try {
    const other = new Versions(w, restoredStore, p, async () => {
      if (!approved) throw Error("cancel")
    })
    const broken = path.join(base, "broken-copy")
    fs.cpSync(backup.path, broken, { recursive: true })
    fs.appendFileSync(path.join(broken, "history.svndump"), "invalid")
    await assert.rejects(other.importHistory(broken), /校验失败/)
    const wrong = new Versions(
      w,
      restoredStore,
      { ...p, root: ensure(path.join(base, "unrelated")) },
      async () => {}
    )
    await assert.rejects(wrong.importHistory(backup.path), /工程身份/)
    approved = false
    await assert.rejects(other.importHistory(backup.path), /cancel/)
    assert.equal(fs.existsSync(other.repo), false)
    approved = true
    write(file, "unrecorded")
    const imported = await other.importHistory(backup.path)
    assert.equal(imported.history.length, 8)
    assert.equal(imported.changes.length, 1)
    assert.equal(fs.readFileSync(safe(root, file), "utf8"), "unrecorded")
    await assert.rejects(other.importHistory(backup.path), /不允许覆盖/)
    const first = await other.status(1)
    await other.restore(first.digest, 1, [file])
    assert.deepEqual(fs.readFileSync(safe(root, file)), orig)
    assert.equal((await other.status()).head, 9)
    assert.equal((await v.status()).head, 8)
    pass(
      "dump and verify · corrupt, wrong project, cancelled and overwrite refused · r1-r8 recovered, no workspace edits until authorized"
    )
  } finally {
    restoredStore.close()
  }
  // 老版快照不认识新增的交接资料，不能把“未跟踪”当作用户同意从磁盘移除。
  const legacyFiles = ["Docs/temp/未确认.md", "config/local.ini"]
  const old = new Transaction(w, path.join(base, "old-manifest"), ["source/"])
  try {
    const oldFiles = [...s.snapshot!.files]
    for (const name of ["main.c", ...legacyFiles]) {
      const data = Buffer.from("original")
      write(name, data)
      old.put("source/" + name, data)
      oldFiles.push({ path: name, hash: sha(data), size: data.length })
    }
    old.put(
      "snapshot.json",
      JSON.stringify({ ...s.snapshot, rev: 9, scope: undefined, count: oldFiles.length, files: oldFiles })
    )
    await old.commit(pathToFileURL(v.repo).href, "原格式清单", 8)
  } finally {
    old.cleanup()
  }
  write("main.c", "new main")
  s = await v.status()
  assert.deepEqual(
    s.changes.map((d) => [d.kind, d.path]),
    [["M", "main.c"]]
  )
  for (const name of legacyFiles) write(name, "local change")
  const privateChanges = await v.status(9)
  assert.equal(privateChanges.changes.length, 3)
  assert.ok(privateChanges.changes.every((d) => d.kind === "M"))
  assert.equal((await v.diff(9, legacyFiles[1], privateChanges.digest)).candidate, "local change")
  const restrictedView = await new Versions(w, store, p, async () => {}, "agent").status()
  assert.deepEqual(
    restrictedView.changes.map((d) => d.path),
    ["main.c"]
  )
  assert.equal(
    restrictedView.snapshot?.files.some((e) => legacyFiles.includes(e.path)),
    false
  )
  pass("legacy local-only files compared in user history, absent from Agent inventory")
  const script = ".ambai/build/app/version-output.ps1"
  const projectScript = "App/project/post.ps1"
  const rootScript = "helper.cmd"
  const drawing = "Docs/原理图/主板.SchDoc"
  const stem = "Release/4660_AMB500_AT32F423RCT7_234S_V100_APP"
  const binary = Buffer.from([0x53, 0x00, 0xff, 0x61])
  const handoff = [
    script,
    projectScript,
    rootScript,
    "Iap/tools/pack.mjs",
    "App/link/flash.lds",
    "Makefile",
    ".ambai/build/build.ps1",
    ".ambai/build/app/check.mjs",
    ".ambai/build/iap/pack.vbs",
    ".ambai/build/scripts/run.js",
    ".ambai/scripts/toolchain.mk",
    ".ambai/scripts/Makefile",
    ".ambai/scripts/CMakeLists.txt",
    ".ambai/scripts/helper.psd1",
    ".ambai/scripts/package.py",
    ".ambai/AGENTS.md",
    ".ambai/tests/instrument-4s.json",
    ".ambai/tests/instrument-presets/onboard.json",
    ".ambai/tests/instrument-acceptance.json",
    ".ambai/tests/app/protocol/uart8_fixtures.csv",
    ".ambai/tests/tools/fake_uv4.cs",
    ".ambai/tests/app/protocol/verify_uart8_fixtures.py",
    ".ambai/knowledge/版本记录.md",
    ".ambai/hardware/board.json",
    ".ambai/hardware/schematics/current.json",
    ".ambai/hardware/schematics/0123456789abcdef0123456789abcdef/主板.SchDoc",
    ".ambai/knowledge-1234567890abcdef.json",
    drawing,
    "Docs/协议点表.xlsx",
    "Docs/验证报告.pdf",
    stem + ".bin",
    stem + ".hex"
  ]
  for (const name of handoff) write(name, name === drawing || name.endsWith(".bin") ? binary : "initial")
  for (const name of [
    "token.cmd",
    "App/project/private/probe.ps1",
    "App/project/.work/not-a-source.js",
    "App/project/Objects/temporary.ps1",
    "App/CMakeFiles/make.mk",
    "App/node_modules/unused/index.cjs",
    "local-data/trace.cmd",
    "Release/old.cmd",
    ".ambai/config.json",
    ".ambai/materials/references.json",
    ".ambai/cache/parsed.json",
    ".ambai/tests/tools/.work/test.uvprojx",
    ".ambai/tests/tools/.work/fake_uv4.cs",
    ".ambai/tests/instrument/service.json",
    ".ambai/tests/instrument-ports.json",
    ".ambai/knowledge/账号密码.json",
    ".ambai/scripts/API Key.json",
    ".ambai/tests/instrument/workbench.db",
    ".ambai/tests/app/raw/readings.csv",
    ".ambai/scripts/credentials.json",
    ".ambai/tests/presets/password.json",
    ".ambai/scripts/secret.py",
    ".ambai/build/app/release/test.hex",
    ".ambai/build/records/history.json",
    ".ambai/knowledge/token.json",
    ".ambai/build/Makefile",
    ".ambai/build/output/run.mjs",
    ".ambai/build/app/CMakeFiles/generated.mk",
    ".ambai/scripts/token.mjs",
    "Docs/private/secret.pdf",
    "Release/archive/old.hex"
  ])
    write(name, "exclude")
  s = await v.status(9)
  assert.deepEqual(s.changes.map((d) => d.path).sort(), [...handoff, ...legacyFiles, "main.c"].sort())
  await assert.rejects(v.restore(s.digest, 9, [script, drawing]), /旧修订/)
  await assert.rejects(v.restore(s.digest, 9, [projectScript, rootScript]), /旧修订/)
  assert.deepEqual(fs.readFileSync(safe(root, drawing)), binary)
  write(legacyFiles[1], "changed while saving")
  s = await v.save(s.digest, "补充工程交接资料")
  assert.equal(s.head, 10)
  assert.equal(s.changes.length, 0)
  assert.equal(s.snapshot!.files.find((e) => e.path === "main.c")?.hash, sha("new main"))
  for (const name of legacyFiles) {
    assert.equal(s.snapshot!.files.find((e) => e.path === name)?.hash, sha("original"))
    assert.equal(
      fs.readFileSync(safe(root, name), "utf8"),
      name === legacyFiles[1] ? "changed while saving" : "local change"
    )
  }
  const filtered = await v.preview({ rev: 10, version: "V100", notes: "只预览", includeBuild: false })
  assert.equal(
    filtered.files.some((f) => handoff.includes(f.path)),
    false
  )
  assert.equal(filtered.sourceCount, s.currentCount - handoff.length)
  assert.equal(filtered.localOnly, handoff.length + legacyFiles.length)
  assert.equal(
    filtered.files.some((e) => legacyFiles.includes(e.path)),
    false
  )
  assert.equal(filtered.workingChanges, 0)
  pass("legacy revision protected, local handoff inventory and server preview kept separate")
  const firstLegacy = await v.status(9)
  await assert.rejects(
    v.restore(firstLegacy.digest, 9, [legacyFiles[1]], async () => {
      write(legacyFiles[1], "during")
    }),
    /状态已变化|摘要不符/
  )
  assert.equal(fs.readFileSync(safe(root, legacyFiles[1]), "utf8"), "during")
  const secondLegacy = await v.status(9)
  await v.restore(secondLegacy.digest, 9, [legacyFiles[1]])
  assert.equal(fs.readFileSync(safe(root, legacyFiles[1]), "utf8"), "original")
  assert.equal(fs.readFileSync(safe(root, legacyFiles[0]), "utf8"), "local change")
  assert.equal(fs.readFileSync(safe(root, "main.c"), "utf8"), "new main")
  pass("retired files preserved across normal saves, stale restore rejected, selected file only")
  write(script, "changed")
  write(projectScript, "changed after open")
  fs.unlinkSync(safe(root, rootScript))
  write(drawing, Buffer.from([1, 0, 2]))
  fs.unlinkSync(safe(root, stem + ".bin"))
  s = await v.status(10)
  const summary = await v.diff(10, drawing, s.digest)
  assert.ok(summary.original.includes(sha(binary)))
  assert.equal((await v.diff(10, script, s.digest)).candidate, "changed")
  assert.equal((await v.diff(10, projectScript, s.digest)).candidate, "changed after open")
  assert.equal((await v.diff(10, rootScript, s.digest)).original, "initial")
  const chosen = s.changes.map((d) => d.path)
  assert.deepEqual(chosen.sort(), [script, projectScript, rootScript, drawing, stem + ".bin"].sort())
  const restored = await v.restore(s.digest, 10, chosen)
  assert.equal(restored.restored, 5)
  assert.equal(restored.backup, 11)
  assert.deepEqual(fs.readFileSync(safe(root, drawing)), binary)
  assert.deepEqual(fs.readFileSync(safe(root, stem + ".bin")), binary)
  assert.equal(fs.readFileSync(safe(root, script), "utf8"), "initial")
  assert.equal(fs.readFileSync(safe(root, projectScript), "utf8"), "initial")
  assert.equal(fs.readFileSync(safe(root, rootScript), "utf8"), "initial")
  pass("new root and project scripts tracked after opening, private and generated scripts excluded")
  pass("binary digest comparison, script, schematic and APP firmware restored byte-for-byte")
  write(stem.replace("_V100_", "_V101_") + ".hex", "ambiguous")
  const multiple = await v.inventory()
  assert.equal(
    multiple.list.some((f) => f.path.startsWith("Release/")),
    false
  )
  assert.equal(multiple.excluded.filter((name) => name.startsWith("Release/")).length, 3)
  await assert.rejects(v.save((await v.status()).digest, "冲突不能按删除提交"), /同名文件/)
  assert.equal((await v.status()).head, 11)
  const alias = safe(root, "Docs/原理图/别名.SchDoc")
  fs.linkSync(safe(root, drawing), alias)
  await assert.rejects(v.inventory(), /链接/)
  pass("ambiguous firmware excluded and hard-linked handoff files rejected")
  const legacyRoot = ensure(path.join(base, "handoff-one"))
  const previous = await w.run<Project>("inspect", { entry: legacyRoot })
  previous.active = ""
  const beforeScripts = new Versions(w, store, previous, async () => {})
  fs.writeFileSync(path.join(legacyRoot, "main.c"), "original")
  const status = await beforeScripts.save((await beforeScripts.status()).digest, "初次交接")
  const oldHandoff = new Transaction(w, path.join(base, "old-handoff"))
  try {
    oldHandoff.put("snapshot.json", JSON.stringify({ ...status.snapshot, rev: 2, scope: "handoff/1" }))
    await oldHandoff.commit(pathToFileURL(beforeScripts.repo).href, "旧交接清单", 1)
  } finally {
    oldHandoff.cleanup()
  }
  fs.writeFileSync(path.join(legacyRoot, rootScript), "old script")
  const oldStatus = await beforeScripts.status()
  await assert.rejects(beforeScripts.restore(oldStatus.digest, 2, [rootScript]), /旧修订/)
  assert.equal(fs.readFileSync(path.join(legacyRoot, rootScript), "utf8"), "old script")
  pass("pre-script handoff revisions cannot remove previously untracked scripts")
  for (const location of [".ambai/project-identity.json", "Test.ambaiproj"]) {
    const identityRoot = fs.mkdtempSync(path.join(base, "identity-"))
    const source = path.join(identityRoot, "main.c")
    const identity = path.join(identityRoot, location)
    ensure(path.dirname(identity))
    const firstId = randomUUID()
    const replace = (id: string) =>
      fs.writeFileSync(
        identity,
        JSON.stringify({
          schema_version: 1,
          project_id: id,
          name: "Legacy",
          firmware_targets: [{ role: "app", project: "missing.uvprojx", target: "Demo" }]
        })
      )
    fs.writeFileSync(source, "original")
    replace(firstId)
    const project = await w.run<Project>("inspect", { entry: identityRoot })
    project.active = ""
    assert.equal(project.uid, firstId)
    const versions = new Versions(w, store, project, async () => {})
    assert.equal((await versions.save((await versions.status()).digest, "初始现场")).head, 1)
    replace(randomUUID())
    fs.writeFileSync(source, "other project")
    const replaced = await versions.status()
    await assert.rejects(versions.save(replaced.digest, "不能归入原历史"), /身份/)
    assert.equal((await versions.status()).head, 1)
    await assert.rejects(versions.restore((await versions.status()).digest, 1, ["main.c"]), /身份/)
    assert.equal(fs.readFileSync(source, "utf8"), "other project")
    assert.equal((await versions.status()).head, 1)
    fs.unlinkSync(identity)
    fs.unlinkSync(source)
    const empty = await versions.status()
    const previousFiles = empty.changes.map((d) => d.path)
    const lateId = randomUUID()
    await assert.rejects(
      versions.restore(empty.digest, 1, previousFiles, async () => replace(lateId)),
      /身份/
    )
    assert.equal(fs.existsSync(source), false)
    assert.equal(JSON.parse(fs.readFileSync(identity, "utf8")).project_id, lateId)
    fs.unlinkSync(identity)
    const recovered = await versions.restore((await versions.status(1)).digest, 1, previousFiles)
    assert.equal(recovered.project.uid, firstId)
    assert.equal(fs.readFileSync(source, "utf8"), "original")
  }
  pass("UUID replacement blocked before save and restore, total loss recovery with manifest or legacy ID")
  fs.writeFileSync(
    path.join(run, "svn-report.json"),
    JSON.stringify({ time: new Date().toISOString(), results, network: false, pass: true }, null, 2)
  )
} finally {
  store.close()
}
