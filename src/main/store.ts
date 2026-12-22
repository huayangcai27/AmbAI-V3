import path from "node:path"
import fs from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { sha, ensure, atomic } from "./files"
import type { Build, Report, Project, Recovery, DebugRecord, DownloadRecord } from "../shared/types"
type History = { build: Build; test: Report; debug: DebugRecord; download: DownloadRecord }

export class Store {
  private db: DatabaseSync
  constructor(public data: string) {
    this.db = new DatabaseSync(path.join(ensure(data), "next.sqlite"))
    try {
      this.db.exec("PRAGMA busy_timeout=5000")
      const version = this.db.prepare("PRAGMA user_version").get()?.user_version
      if (version !== 0 && version !== 1) throw Error("本机资料由其他版本创建，请使用对应版本打开。")
      // 旧库第一次升级前保留一致快照，包含尚在 WAL 中的数据。新建空库不留空备份。
      if (!version && this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get()) {
        const dir = fs.mkdtempSync(path.join(ensure(path.join(data, "backups")), "before-v1-"))
        const file = path.join(dir, "next.sqlite")
        this.db.prepare("VACUUM INTO ?").run(file)
        const backup = new DatabaseSync(file, { readOnly: true })
        try {
          if (backup.prepare("PRAGMA quick_check").get()?.quick_check !== "ok")
            throw Error("升级前备份无法通过检查，已停止升级。")
        } finally {
          backup.close()
        }
      }
      this.db.exec(
        "PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT NOT NULL); CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY, project TEXT NOT NULL, target TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL); CREATE INDEX IF NOT EXISTS records_scope ON records(project,target,kind); PRAGMA user_version=1; COMMIT"
      )
    } catch (error) {
      this.db.close()
      throw error
    }
  }
  get<T>(key: string, fallback: T): T {
    const row = this.db.prepare("SELECT v FROM settings WHERE k=?").get(key)
    return row ? JSON.parse(row.v as string) : fallback
  }
  set(key: string, value: unknown) {
    this.db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)").run(key, JSON.stringify(value))
    return value
  }
  // 任务正文和侧栏索引同一条语句提交，中断时不会只留下其中一份。
  saveAgent(id: string, task: unknown, index: unknown, origin?: {id:string}) {
    if(origin){
      this.db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?),(?,?),('agent/index',?)")
        .run("agent/task/"+id,JSON.stringify(task),"agent/task/"+origin.id,JSON.stringify(origin),JSON.stringify(index))
      return
    }
    this.db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?),('agent/index',?)")
      .run("agent/task/" + id, JSON.stringify(task), JSON.stringify(index))
  }
  activity(){
    return this.db.prepare("SELECT project,target,kind,json_extract(data,'$.time') AS time FROM records WHERE kind='build' OR (kind='test' AND json_extract(data,'$.type')='bench')").all()
  }
  key(p: Pick<Project,"uid"|"root">) {
    return sha(p.uid + "\0" + p.root.toLowerCase())
  }
  folder(p: Project) {
    return ensure(path.join(this.data, "projects", this.key(p)))
  }
  private draftKey(p: Project) {
    return "draft/" + this.key(p) + "/" + sha(p.active) + "/"
  }
  journal(p: Project, file: string, digest?: string, draft?: string) {
    const key = this.draftKey(p) + sha(file)
    if (digest !== undefined && draft !== undefined)
      this.set(key, { file, digest, draft, time: new Date().toISOString() })
    else this.db.prepare("DELETE FROM settings WHERE k=?").run(key)
  }
  recover(p: Project): Recovery[] {
    return this.db
      .prepare("SELECT v FROM settings WHERE k GLOB ?")
      .all(this.draftKey(p) + "*")
      .map((row) => JSON.parse(String(row.v)) as Recovery)
      .filter((d) => p.files.includes(d.file))
  }
  record<K extends keyof History>(p: Project, kind: K, value: History[K]) {
    const body = JSON.stringify(value, null, 2)
    if ("file" in value) atomic(value.file, body)
    this.db.prepare("INSERT INTO records VALUES(?,?,?,?,?)").run(value.id, this.key(p), p.active, kind, body)
  }
  recordPair(p: Project, report: Report, other: Project, peer: Report) {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      this.record(p, "test", report)
      this.record(other, "test", peer)
      this.db.exec("COMMIT")
    } catch (e) {
      this.db.exec("ROLLBACK")
      throw e
    }
  }
  history<T>(p: Project, kind: keyof History, limit = 30): T[] {
    return this.db
      .prepare("SELECT data FROM records WHERE project=? AND target=? AND kind=? ORDER BY rowid DESC LIMIT ?")
      .all(this.key(p), p.active, kind, limit)
      .map((r) => JSON.parse(r.data as string))
  }
  // 只查当前导入批次已在本机查看过的修订，不连接服务器或创建工作副本。
  cachedRevisions(p:Project){
    const base="svn/"+this.key(p)
    const prefix=base+"/history/"+this.get(base+"/import","")
    return this.db.prepare("SELECT k,v FROM settings WHERE k GLOB ? AND json_extract(v,'$.target')=? ORDER BY CAST(json_extract(v,'$.rev') AS INTEGER) DESC LIMIT 50")
      .all(prefix+"[0-9]*",p.active).flatMap(row=>{
        const rev=JSON.parse(row.v as string) as import("../shared/svn").Revision
        return row.k===prefix+rev.rev?[rev]:[]
      })
  }
  lastBuild(p: Project): Build | undefined {
    const row = this.db
      .prepare(
        "SELECT data FROM records WHERE project=? AND target=? AND kind='build' AND (json_extract(data,'$.action')!='translate' OR json_extract(data,'$.passed')=0) ORDER BY rowid DESC LIMIT 1"
      )
      .get(this.key(p), p.active)
    return row ? JSON.parse(row.data as string) : undefined
  }
  lastReplay(p: Project): Report | undefined {
    const row = this.db
      .prepare(
        "SELECT data FROM records WHERE project=? AND target=? AND kind='test' AND json_extract(data,'$.type')='replay' ORDER BY rowid DESC LIMIT 1"
      )
      .get(this.key(p), p.active)
    return row ? JSON.parse(row.data as string) : undefined
  }
  report(p: Project, id: string): Report {
    const row = this.db
      .prepare("SELECT data FROM records WHERE project=? AND target=? AND kind='test' AND id=?")
      .get(this.key(p), p.active, id)
    if (!row) throw Error("当前工程和目标中未找到原始报告")
    return JSON.parse(row.data as string)
  }
  remember(p: Project) {
    this.set(
      "recent",
      [p.entry, ...this.get<string[]>("recent", []).filter((x) => x !== p.entry && fs.existsSync(x))].slice(
        0,
        15
      )
    )
    if (p.active) this.set("target/" + this.key(p), p.active)
  }
  close() {
    this.db.close()
  }
}
