import { execFile, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { z } from "zod"
import { attachmentLimits, type AttachmentInput } from "../shared/attachments"
import { captureLimits, type CaptureBudget } from "../shared/capture"

const limits = {
  slots: z.number().int().positive().max(attachmentLimits.count),
  bytes: z.number().int().positive().max(attachmentLimits.total)
}
export const captureRequest = z.strictObject(limits)
export const editRequest = z.strictObject({...limits, attachmentId:z.uuid()})
export const windowRequest = z.strictObject({
  ...limits, id: z.string().min(1).max(256), title: z.string().max(8192)
})

type WindowRow = {id:string;name:string}
type WindowIdentity = {pid:number;started:string}
const handleOf = (id:string) => /^window:([1-9]\d{0,18}):\d+$/.exec(id)?.[1]

export async function keilOwners(directory:string, rows:WindowRow[],expected:string) {
  if (!path.isAbsolute(expected) || path.basename(expected).toLowerCase()!=="uv4.exe")
    throw Error("请先在工具路径中指定 UV4.exe。若只需普通画面，可以使用「附加窗口」。")
  const handles = new Set(rows.map(r=>handleOf(r.id)).filter((id):id is string=>!!id))
  const result = new Map<string,WindowIdentity>()
  if (!handles.size) return result
  if (handles.size>2048) throw Error("窗口过多，请关闭部分窗口再重试。")
  const text = await new Promise<string>((resolve,reject)=>{
    const failed = () => reject(Error("无法核对窗口进程，请检查 AmbAI 截图组件。"))
    const child = execFile(path.join(directory,"AmbAI.Capture.exe"),["--keil-windows"],
      {cwd:directory,windowsHide:true,timeout:5000,maxBuffer:128*1024,encoding:"utf8"},
      (error, data) => error ? failed() : resolve(data))
    child.stdin!.once("error",failed)
    child.stdin!.end([Buffer.from(expected,"utf8").toString("base64"),...handles,".",""].join("\n"))
  })
  for (const line of text.trim().split(/\r?\n/)) {
    if (!line) continue
    const match = /^(\d+) ([1-9]\d{0,9}) ([1-9]\d{0,18})$/.exec(line)
    if (!match || !handles.has(match[1]) || result.has(match[1])) throw Error("无法确认窗口所属进程。")
    result.set(match[1],{pid:Number(match[2]),started:match[3]})
  }
  return result
}

// 选择票据只在主进程保留，取帧前后都要复查原句柄、进程及创建时间，防止句柄/PID 被复用。
export class KeilSelection {
  private tickets = new Map<string,WindowRow & WindowIdentity & {expected:string}>()
  constructor(private owners:(rows:WindowRow[],expected:string)=>Promise<Map<string,WindowIdentity>>){}
  async list(rows:WindowRow[],expected:string) {
    const owners = await this.owners(rows,expected)
    const capturedAt = new Date().toISOString()
    this.tickets.clear()
    return rows.flatMap(row=>{
      const owner=owners.get(handleOf(row.id) ?? "")
      if (!owner) return []
      const id=randomUUID()
      this.tickets.set(id,{...row,...owner,expected})
      return [{id,name:row.name,process:"UV4.exe" as const,pid:owner.pid,capturedAt}]
    })
  }
  async take<T>(id:string,title:string,expected:()=>string,frame:(windowId:string,pid:number)=>Promise<T>) {
    const ticket=this.tickets.get(id)
    this.tickets.delete(id)
    if (!ticket || ticket.name!==title) throw Error("Keil 窗口选择已失效，请重新选择。")
    const verify=async()=>{
      const owner=(await this.owners([ticket],ticket.expected)).get(handleOf(ticket.id) ?? "")
      if (!owner || expected()!==ticket.expected || owner.pid!==ticket.pid || owner.started!==ticket.started)
        throw Error("Keil 窗口或所属进程已变化，请重新选择。")
    }
    await verify()
    const image=await frame(ticket.id,ticket.pid)
    await verify()
    return image
  }
}

/** 只接受完整、有界的 PNG 批次。取消、崩溃和未写完的分片都不会产生部分附件。 */
export function decodeCapture(data: Buffer, name: string, budget: CaptureBudget): AttachmentInput[] {
  const invalid = Error("截图组件返回的数据不完整或超过附件限制，请缩小选区后重试。")
  if (data.length < 4) throw invalid
  const count = data.readUInt32LE(0)
  if (!count || count > budget.slots || data.length > budget.bytes + 4 * (count + 1)) throw invalid
  const files: AttachmentInput[] = []
  let offset = 4
  for (let i = 0; i < count; i++) {
    if (offset + 4 > data.length) throw invalid
    const size = data.readUInt32LE(offset)
    offset += 4
    if (size < 45 || size > captureLimits.bytes || offset + size > data.length) throw invalid
    const png = data.subarray(offset,offset + size)
    if (png.toString("hex",0,16) !== "89504e470d0a1a0a0000000d49484452" ||
        png.toString("hex",size-12) !== "0000000049454e44ae426082") throw invalid
    const w = png.readUInt32BE(16), h = png.readUInt32BE(20)
    if (!w || !h || Math.max(w,h) > captureLimits.maxSide || w*h > captureLimits.maxPixels) throw invalid
    const suffix = count > 1 ? "-" + String(i+1).padStart(2,"0") : ""
    files.push({name: name + suffix + ".png", data: new Uint8Array(png)})
    offset += size
  }
  if (offset !== data.length) throw invalid
  return files
}

// 一次调用一个进程。stdin 仅接收主进程选定的窗口图，stdout 仅返回最终成图。
export function runDefuSnap(
  directory: string, settings: string, name: string, budget: CaptureBudget, signal: AbortSignal, input?: Buffer
): Promise<AttachmentInput[] | null> {
  return new Promise((resolve,reject) => {
    const child = spawn(path.join(directory,"AmbAI.Capture.exe"), [
      input ? "--image" : "--region", settings, String(budget.slots), String(budget.bytes), String(process.pid)
    ], {cwd:directory, windowsHide:true, signal, stdio:"pipe"})
    const chunks: Buffer[] = []
    let received = 0, failure = ""
    child.once("error", () => signal.aborted ? resolve(null) :
      reject(Error("无法启动截图组件，请检查 AmbAI.Capture.exe 与 .NET Framework 4.8。")))
    child.stdout.on("data", (chunk: Buffer) => {
      received += chunk.length
      if (received > budget.bytes + 4 * (budget.slots + 1)) {
        child.kill()
        reject(Error("截图超过剩余附件容量，请缩小选区后重试。"))
      } else chunks.push(chunk)
    })
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", chunk => { failure = (failure + chunk).slice(0,512) })
    child.stdin.once("error", () => {
      child.kill()
      reject(Error("截图组件无法接收窗口画面，请重新截图。"))
    })
    child.once("close", code => {
      if (signal.aborted || (code === 2 && !received)) return resolve(null)
      if (code !== 0) return reject(Error(failure || "截图组件意外关闭，请重新截图。"))
      try { resolve(decodeCapture(Buffer.concat(chunks), name, budget)) }
      catch (error) { reject(error) }
    })
    if (input) {
      const length = Buffer.alloc(4)
      length.writeUInt32LE(input.byteLength)
      child.stdin.write(length)
    }
    child.stdin.end(input)
  })
}
