import { contextBridge, ipcRenderer, webUtils } from "electron"
import type { Bridge, AppEvent } from "../shared/types"
const api: Bridge = {
  droppedPath:file=>webUtils.getPathForFile(file),
  call: (op, args, token) => ipcRenderer.invoke("next:command", op, args, token),
  subscribe: (fn) => {
    const listener = (_: unknown, event: AppEvent) => fn(event)
    ipcRenderer.on("next:event", listener)
    return () => ipcRenderer.removeListener("next:event", listener)
  }
}
if (location.href === "ambai-next://workbench/index.html") contextBridge.exposeInMainWorld("ambai", api)
