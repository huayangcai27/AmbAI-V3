import { BrowserWindow, protocol, screen, net, type Rectangle } from "electron"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { safe } from "./files"

const scheme = "ambai-next"
export const uiUrl = scheme + "://workbench/index.html"
export const popoutUrl = scheme + "://workbench/popout.html"
protocol.registerSchemesAsPrivileged([
  { scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }
])
export function registerUI(base: string) {
  const root = path.join(base, "out", "ui")
  protocol.handle(scheme, (request) => {
    const uri = new URL(request.url)
    if (
      request.method !== "GET" ||
      uri.host !== "workbench" ||
      uri.username ||
      uri.password ||
      !/^\/(?:(?:index|popout)\.html|assets\/[A-Za-z0-9_.-]+\.(?:js|css|ttf|woff2?|png|svg))$/.test(uri.pathname)
    )
      return new Response("Missing", { status: 404 })
    const file = safe(root, uri.pathname.slice(1))
    return net.fetch(pathToFileURL(file).href)
  })
  screen.on("display-removed", reposition)
  screen.on("display-metrics-changed", reposition)
}
function visible(bounds: Rectangle, work: Rectangle) {
  const horizontal = Math.min(bounds.x + bounds.width, work.x + work.width) - Math.max(bounds.x, work.x)
  return horizontal >= 100 && bounds.y >= work.y && bounds.y + 28 <= work.y + work.height
}
export function reposition() {
  const displays = screen.getAllDisplays()
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.isMinimized() || window.isMaximized() || window.isFullScreen()) continue
    const rect = window.getBounds()
    if (displays.some((d) => visible(rect, d.workArea))) continue
    const area = screen.getDisplayMatching(rect).workArea
    const width = Math.min(rect.width, area.width),
      height = Math.min(rect.height, area.height)
    window.setBounds({
      x: area.x + Math.round((area.width - width) / 2),
      y: area.y + Math.round((area.height - height) / 2),
      width,
      height
    })
  }
}
