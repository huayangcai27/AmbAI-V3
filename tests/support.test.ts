import { it, expect, vi, afterEach } from "vitest"
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Store } from "../src/main/store"
import { Support } from "../src/main/support"

const service="https://maintenance.invalid"
const vault={isEncryptionAvailable:()=>true,encryptString:(s:string)=>Buffer.from(s),decryptString:(b:Buffer)=>b.toString()}
const ticket={kind:"功能建议",module:"IDE",title:"标题",version:"测试",body:"正文"}
const setup=(data="")=>{
  const m=new Map<string,unknown>()
  const store={data,get:(k:string,f:unknown)=>m.get(k)??f,set:(k:string,v:unknown)=>m.set(k,v)} as unknown as Store
  return (server=service)=>new Support(store,vault,server)
}
afterEach(()=>vi.unstubAllGlobals())
it("未配置、非 HTTPS 和更换服务时不发送。故障后跨重启保持原提交号和独立回执",async()=>{
  const create=setup()
  const request=vi.fn().mockRejectedValueOnce(Error()).mockResolvedValueOnce(Response.json({status:"已受理",reply:"确认"}))
  vi.stubGlobal("fetch",request)
  for(const url of ["","http://maintenance.invalid","https://user@maintenance.invalid"])
    await expect(create(url).run({action:"submit",ticket})).rejects.toThrow("尚未配置")
  expect(request).not.toHaveBeenCalled()
  const attached={...ticket,diagnostics:"已检查的日志",screenshot:"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}
  await expect(create().run({action:"submit",ticket:{...attached,screenshot:"data:text/plain;base64,AAAA"}})).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
  const {tickets:[row]}=await create().run({action:"submit",ticket:attached})
  expect(row.pending).toBe(true)
  expect(row).not.toHaveProperty("secret")
  const op={action:"refresh",id:row.id}
  await expect(create("https://other.invalid").run(op)).rejects.toThrow("原反馈服务")
  expect((await create().run(op)).tickets[0].status).toBe("已受理")
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[0][0]).toBe(request.mock.calls[1][0])
  expect(request.mock.calls[0][1].headers).toEqual(request.mock.calls[1][1].headers)
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual(attached)
})
it("下载时核验渠道、内容与最新推送状态，不启动安装",async()=>{
  const data=fs.mkdtempSync(path.join(os.tmpdir(),"ambai-maintenance-"))
  try{
    const s=setup(data)()
    const bytes=Buffer.from("offline test contents")
    const digest=createHash("sha256").update(bytes).digest("hex")
    const info={channel:"stable",file:"test.exe",digest,version:"1.0.0",seq:4,notes:"开发测试"}
    const get={action:"download",channel:"stable",seq:4,digest}
    const request=vi.fn()
    vi.stubGlobal("fetch",request)
    request.mockResolvedValueOnce(Response.json({...info,channel:"beta"}))
    await expect(s.run(get)).rejects.toThrow("渠道")
    request.mockResolvedValueOnce(Response.json(info)).mockResolvedValueOnce(new Response("mismatch"))
    await expect(s.run(get)).rejects.toThrow("核验")
    request.mockResolvedValueOnce(Response.json(info)).mockResolvedValueOnce(new Response(bytes)).mockResolvedValueOnce(Response.json(null))
    await expect(s.run(get)).rejects.toThrow("核验")
    expect(fs.readdirSync(data,{recursive:true}).some(f=>String(f).endsWith(".exe")||String(f).endsWith(".part"))).toBe(false)
    request.mockResolvedValueOnce(Response.json(info)).mockResolvedValueOnce(new Response(bytes)).mockResolvedValueOnce(Response.json(info))
    expect(fs.readFileSync(path.join((await s.run(get)).folder!,info.file))).toEqual(bytes)
  }finally{fs.rmSync(data,{recursive:true,force:true})}
})
