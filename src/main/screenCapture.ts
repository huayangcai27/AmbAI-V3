import { app, BrowserWindow, desktopCapturer, screen } from "electron"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import {
  captureName, captureSize, keilCaptureName, type CaptureBudget, type KeilCaptureMeta
} from "../shared/capture"
import { captureRequest, editRequest, KeilSelection, keilOwners, runDefuSnap, windowRequest } from "./defuBridge"

let busy = false
const directory = () => path.join(app.getAppPath(),"out","DefuSnap")
const selection = new KeilSelection((rows,expected)=>keilOwners(directory(),rows,expected))

export async function listWindows() {
  const sources = await desktopCapturer.getSources({types:["window"], thumbnailSize:{width:0,height:0}})
  return sources.map(({id,name}) => ({id,name}))
}

export async function listKeilWindows(expected:string): Promise<KeilCaptureMeta[]> {
  return selection.list(await listWindows(),expected)
}

async function snapshot(id:string, title:string, pid?:number) {
  const displays = screen.getAllDisplays()
  const bounds = displays.map(d => captureSize(d.size,d.scaleFactor))
  const thumbnailSize = captureSize({
    width: Math.max(2560,...bounds.map(b => b.width)),
    height: Math.max(1600,...bounds.map(b => b.height))
  },1)
  const sources = await desktopCapturer.getSources({types:["window"], thumbnailSize})
  const found = sources.find(item => item.id === id)
  if (!found || found.name !== title || found.thumbnail.isEmpty())
    throw Error("窗口已改变或无法截取，请还原窗口后重新选择。")
  const name = pid ? keilCaptureName(found.name)+"-PID"+pid : captureName()
  return {png: found.thumbnail.toPNG(), name}
}

export async function capture(parent: BrowserWindow, raw: unknown, target: "region" | "window" | "keil" | "edit",
  options?:{original?:(id:string)=>Promise<{name:string;png:Buffer}>;uv4?:()=>string}) {
  const budget: CaptureBudget = target === "region" ? captureRequest.parse(raw) :
    target === "edit" ? editRequest.parse(raw) : windowRequest.parse(raw)
  if (busy) throw Error("截图正在进行，请先完成或取消当前截图。")
  busy = true
  const abort = new AbortController()
  const stop = () => abort.abort()
  const hidden: BrowserWindow[] = []
  parent.once("closed", stop)
  app.once("will-quit", stop)
  try {
    // 选窗时先抓帧，允许用户截取 AmbAI 自身。框选时先隐藏工作台及其弹出会话。
    let image:{name:string;png:Buffer}|undefined
    if (target === "edit") {
      if (!options?.original) throw Error("无法读取原图。")
      image=await options.original(editRequest.parse(raw).attachmentId)
    } else if (target !== "region") {
      const {id,title}=windowRequest.parse(raw)
      if(target === "keil"){
        if(!options?.uv4)throw Error("请先指定 UV4.exe。")
        image=await selection.take(id,title,options.uv4,(hwnd,pid)=>snapshot(hwnd,title,pid))
      } else image=await snapshot(id,title)
    }
    if (abort.signal.aborted) return null
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isVisible() && !win.isMinimized()) { hidden.push(win); win.hide() }
    }
    if (!image) await delay(100)
    if (abort.signal.aborted) return null
    return await runDefuSnap(
      directory(), path.join(app.getPath("userData"),"capture"),
      image?.name ?? captureName(),budget,abort.signal,image?.png
    )
  } finally {
    busy = false
    parent.removeListener("closed", stop)
    app.removeListener("will-quit", stop)
    if (!abort.signal.aborted) {
      for (const win of hidden) if (!win.isDestroyed()) win.showInactive()
      if (hidden.includes(parent) && !parent.isDestroyed()) parent.focus()
    }
  }
}
