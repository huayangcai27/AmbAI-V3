import { spawn } from "node:child_process"
import path from "node:path"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
const local = path.resolve("runtime/electron.exe")
const exe = existsSync(local) ? local : createRequire(import.meta.url)("electron")
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(exe, [".", ...process.argv.slice(2)], { env, stdio: "inherit", windowsHide: true })
child.on("exit", (code) => (process.exitCode = code ?? 1))
