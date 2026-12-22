import fs from "node:fs"
import path from "node:path"
import { afterEach,beforeEach,expect,it,vi } from "vitest"
import { artifactIndex,linkBuild } from "../src/main/agentArtifacts"
import { prepareDelivery } from "../src/main/productDelivery"
import { ensure,sha } from "../src/main/files"
import { Store } from "../src/main/store"
import type { Worker } from "../src/main/tools"
import type { Project,Build } from "../src/shared/types"

// 样本只带历史镜像，没有原先机器上的数据库。仅替代当前构建凭据，实际解析 ELF、HEX 并合成。
vi.mock("../src/main/build",async original=>({
  ...await original<typeof import("../src/main/build")>(),
  validateBuild:async (_:unknown,p:Project,b:Build)=>{
    if (!b.passed || b.source!=="fixture") throw Error("stale")
    return path.join(p.root,b.outputs[0].file)
  }
}))
let p:Project,store:Store,dir:string
beforeEach(()=>{
  dir=fs.mkdtempSync(path.join(ensure(path.resolve("out/test")),"artifact-test-"))
  store=new Store(path.join(dir,"records"))
  p={root:ensure(path.join(dir,"copy")),active:"app",uid:"same",entry:path.join(dir,"copy"),
    targets:[{id:"app",backend:"GCC",stem:"firmware",label:"app",binaryDir:"app",listingDir:"app"}]} as Project
  ensure(path.join(p.root,"app"))
})
afterEach(()=>{
  store.close()
  if(path.dirname(dir)===path.resolve("out/test") && path.basename(dir).startsWith("artifact-test-"))
    fs.rmSync(dir,{recursive:true})
})
function build(q:Project,files:string[]) {
  return {id:q.active+"-batch",action:"build",time:"2026-12-16",passed:true,source:"fixture",
    root:q.root,uid:q.uid,target:q.active,log:"Using Compiler 'V5.06 update 7 (build 960)'",
    outputs:files.map(file=>{
      const data=fs.readFileSync(path.join(q.root,file))
      return {file,bytes:data.length,hash:sha(data)}
    })} as Build
}
it("同名文件不共享任务，变化、过期、失败和缺失独立标识",async()=>{
  const f="app/firmware.hex",file=path.join(p.root,f)
  const list=(q=p)=>artifactIndex({} as Worker,store,q)
  fs.writeFileSync(file,"secret-hex")
  expect((await list())[0].status).toContain("未验证")
  const b=build(p,[f])
  store.record(p,"build",b)
  linkBuild(store,p,p,b,"taskA")
  expect((await list())[0].task).toBe("taskA")
  expect(JSON.stringify(await list())).not.toContain("secret-hex")
  const other={...p,root:ensure(path.join(dir,"other"))}
  ensure(path.join(other.root,"app"))
  fs.writeFileSync(path.join(other.root,f),"secret-hex")
  expect((await list(other))[0].task).toBeUndefined()
  expect((await list(other))[0].status).toContain("未验证")
  store.record(p,"build",{...b,id:"new",source:"changed"})
  expect((await list())[0].status).toContain("过期")
  store.record(p,"build",{...b,id:"failed",passed:false,outputs:[]})
  expect((await list())[0].status).toBe("构建失败")
  fs.writeFileSync(file,"changed!!!")
  expect((await list()).some(r=>r.status==="内容已变化")).toBe(true)
  fs.unlinkSync(file)
  expect((await list()).some(r=>r.status==="文件缺失")).toBe(true)
  expect((await list()).some(r=>r.status.includes("当前构建通过"))).toBe(false)
})

const copies=process.env.AMBAI_AC5_COPIES
const root=copies||process.env.AMBAI_ASSISTANT_IMAGES
it.runIf(root).each(["4660-AC5",copies?"4545-AC5":"4545-GCC"])("%s 合并 HEX 与 APP BIN 按来源逐字节复核",async name=>{
  const [code,backend]=name.split("-"),offset=code==="4660"?32768:16384
  const chip=code==="4660"?"AT32F423RCT7":"AT32F423CCT7"
  const bindings=["iap","app"].map(role=>({role,targetId:role,release:true}))
  p.product={chip,schema:2,model:"TEST",description:"sample",bindings} as Project["product"]
  p.targets=bindings.map(({role})=>({
    id:role,label:role,backend,device:chip,stem:"firmware",binaryDir:role,listingDir:role,
    flashOrigin:0x08000000+(role==="app"?offset:0),flashLength:role==="app"?262144-offset:(code==="4660"?32768:12288),
    toolVersion:"5060960::V5.06 update 7 (build 960)::"
  })) as Project["targets"]
  for (const {role} of bindings) {
    if(copies)expect(fs.existsSync(path.join(copies,code+".json"))).toBe(true)
    const src=copies?path.join(copies,code,".ambai","build",role,"keil","output"):path.join(root!,name+"-"+role,"rebuild")
    ensure(path.join(p.root,role))
    const files=fs.readdirSync(src).filter(s=>/\.(axf|elf|hex|bin)$/i.test(s) && (!copies || code!=="4660" || role!=="app" || s.includes("_V100."))).sort((a,b)=>Number(!/\.(elf|axf)$/.test(a))-Number(!/\.(elf|axf)$/.test(b))).map(s=>{
      const rel=role+"/firmware"+path.extname(s)
      fs.copyFileSync(path.join(src,s),path.join(p.root,rel))
      expect(fs.readFileSync(path.join(p.root,rel)).equals(fs.readFileSync(path.join(src,s)))).toBe(true)
      return rel
    })
    const q={...p,active:role}
    store.record(q,"build",build(q,files))
  }
  const version=code==="4545"?0x8065:100
  const worker={run:async(op:string)=>op==="inspect"?p:{findings:[],firmware:bindings.map(({role})=>({role,code:Number(code),version:role==="app"?version:undefined}))}} as unknown as Worker
  if(backend==="GCC"){
    await expect(prepareDelivery(worker,p,q=>store.lastBuild(q),()=>undefined)).rejects.toThrow(/缺少唯一的正式目标/)
    return
  }
  const pair=await prepareDelivery(worker,p,q=>store.lastBuild(q),()=>undefined)
  expect(pair.preview.stem).toBe(code+"_TEST_"+chip+"_sample_"+(code==="4545"?"T101":"V100")+"_APP")
  expect(pair.preview.blocks.join(" ")).not.toMatch(/尚未确认标准版本|尚未确认软件编号/)
  const single={...p,product:{...p.product!,bindings:p.product!.bindings.filter(b=>b.role==="iap")}}
  const iapWorker={run:async(op:string)=>op==="inspect"?single:{findings:[],firmware:[{role:"iap",code:Number(code)}]}} as unknown as Worker
  await expect(prepareDelivery(iapWorker,single,q=>store.lastBuild(q),()=>undefined)).rejects.toThrow("产品交付必须包含 APP")
  const release=ensure(path.join(p.root,"Release"))
  const bin=path.join(release,pair.preview.stem+".bin")
  fs.writeFileSync(bin,pair.bin)
  fs.writeFileSync(path.join(release,pair.preview.stem+".hex"),pair.hex)
  expect(sha(pair.bin)).toBe(pair.preview.inputs.find(i=>i.role==="app")!.hash)
  const rows=(await artifactIndex(worker,store,p)).filter(r=>r.kind==="交付")
  expect(rows.find(r=>r.file?.endsWith(".hex"))?.detail).toMatch(/IAP.*APP/)
  expect(rows.find(r=>r.file?.endsWith(".bin"))?.detail).toMatch(/^APP/)
  fs.appendFileSync(bin,"x")
  expect((await artifactIndex(worker,store,p)).find(r=>r.kind==="交付" && r.file?.endsWith(".bin"))?.status).toBe("内容已变化")
})
