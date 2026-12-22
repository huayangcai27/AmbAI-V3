import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"
import { projectEvidence } from "../src/main/projectEvidence"
import type { Project, Target } from "../src/shared/types"
import { ensure, sha } from "../src/main/files"

let p: Project, t: Target
const issue = { category:"partition",path:"App/board.uvprojx",message:"冲突",role:"app" } as const
const hex = ":020000040800F2\n:01800000017E\n:00000001FF"
const put = (name:string, text:string) => fs.writeFileSync(path.join(p.root,name),text)
const read = (version=0)=>projectEvidence(p,issue,version,()=>false,async()=>undefined)
beforeEach(()=>{
  const root = fs.mkdtempSync(path.join(ensure(path.resolve("out/test")),"evidence-unit-"))
  t = {id:"app",backend:"AC5",name:"Demo",device:"AT32F423RCT7",groups:[],project:issue.path,
    flashOrigin:0x08008000,flashLength:0x38000,binaryDir:"bin",listingDir:"bin",stem:"Demo",linker:"",
    options:{linker:{targetLayout:true},regions:{IROM1:{source:"OCR_RVCT4",start:0x08008000,size:0x40000}}}
  } as unknown as Target
  p = {root,active:t.id,uid:"abc",targets:[t],files:[],product:{bindings:[{targetId:t.id,role:"app"}]}} as unknown as Project
  ensure(path.join(root,"bin"))
  put("bin/Demo.hex",hex)
  put("bin/Demo.sct","LR_IROM1 0x08008000 0x00040000 {\n}")
  put("bin/Demo.map","Load Region LR_IROM1 (Base: 0x08008000, Size: 0x00000001, Max: 0x00040000, ABSOLUTE)")
})
afterEach(()=>{
  if(path.dirname(p.root)===path.resolve("out/test") && path.basename(p.root).startsWith("evidence-unit-"))
    fs.rmSync(p.root,{recursive:true,force:true})
})
it("把链接上限、有效字节和构建来源分开，文件内容变更使预览失效",async()=>{
  const before=await read()
  expect(before.text).toContain("上限超出主 Flash 32 KiB。此 HEX 未超出主 Flash。")
  expect(before.text).toContain("SCT 与 MAP 范围一致")
  expect(before.text).toContain("最后字节 0x08008000")
  expect((await read(1)).digest).not.toBe(before.digest)
  put("bin/Demo.hex",hex.replace("017E","027D"))
  const changed=await read()
  expect(changed.text).toBe(before.text)
  expect(changed.digest).not.toBe(before.digest)
  put("bin/Demo.map","Load Region LR_IROM1 (Base: 0x08008000, Size: 0x1, Max: 0x38000)")
  expect((await read()).text).toContain("SCT 与 MAP 范围不一致")
})
it("拒绝损坏的镜像，共用输出不能归入单个目标，未知芯片不借用其他型号容量",async()=>{
  put("bin/Demo.hex",hex.replace("017E","027E"))
  expect((await read()).text).toContain("未取得可核验的 HEX")
  put("bin/Demo.hex",hex)
  t.device="AT32F423RBT7"
  expect((await read()).text).not.toMatch(/256 KiB|未超出主 Flash|上限超出主 Flash/)
  p.hiddenTargets=[{...t,id:"other"}]
  expect((await read()).text).not.toMatch(/最后字节|SCT 与 MAP 范围一致/)
})
it("GCC 按 FLASH 配置和 MAP 对照，主 Flash 末端的首个越界字节可检出",async()=>{
  t.backend="GCC"
  t.options!.regions.IROM1={source:"cmake/app.ld",start:0x08008000,size:0x38000}
  put("bin/Demo.map","FLASH 0x08008000 0x00038000 xr")
  put("bin/Demo.hex",":020000040804EE\n:0100000001FE\n:00000001FF")
  const result=await read()
  expect(result.text).toContain("MAP 第 1 行 FLASH")
  expect(result.text).toContain("含主 Flash 范围外数据")
  expect(result.text).toContain("最后字节 0x08040000")
  expect(result.text).not.toContain(".sct")
})
it("单个文件核验通过不替其他产物背书，授权只选取指定源码常量",async()=>{
  ensure(path.join(p.root,"App"))
  p.files=["App/iap_record.h"]
  put(p.files[0],"/*\n#define IAP_APP_END 0xBAD\n*/\n#define IAP_APP_BASE 0x08008000UL\n#define PRIVATE 200")
  const result=await projectEvidence(p,issue,0,()=>true,async()=>({
    outputs:[{file:"bin/Demo.hex",hash:sha(hex)}]
  } as import("../src/shared/types").Build))
  expect(result.text).toContain(".hex（已核验构建记录）")
  expect(result.text).toContain(".map（磁盘文件）")
  expect(result.text).toContain("iap_record.h:4")
  expect(result.text).not.toMatch(/PRIVATE|BAD/)
})
