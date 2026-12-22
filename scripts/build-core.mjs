import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync } from "node:fs"
import path from "node:path"
const target = path.resolve(process.env.CARGO_TARGET_DIR || "target")
execFileSync("cargo", ["build","--locked","--release","-p","ambai-core","--target-dir",target],{stdio:"inherit",windowsHide:true})
mkdirSync("out",{recursive:true})
copyFileSync(path.join(target,"release","ambai-core.exe"),"out/ambai-core.exe")
