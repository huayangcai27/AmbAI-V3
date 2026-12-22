import { afterEach, describe, expect, it, vi } from "vitest"
import { authorizeHardware, type HardwareEvidence } from "../src/main/hardwareGrant"
import { setConfirmHandler } from "../src/main/permissions"
import type { ConfirmRequest } from "../src/shared/permissions"

const snapshot = (): HardwareEvidence => ({ configuration:"app",connection:"session-1",image:"b1",device:"probe-A",download:true })
const run = (signal:AbortSignal, state:HardwareEvidence, action="keil.flash") =>
  authorizeHardware({action,globalMode:"full"},signal,true,{},async()=>({...state}))

afterEach(()=>setConfirmHandler(null))
describe("独立硬件授权，仅使用模拟证据",()=>{
  it("调试前自动下载也受禁止烧录的项目规则约束",async()=>{
    const grant=vi.fn(()=>"task" as const)
    setConfirmHandler(grant)
    const signal=new AbortController().signal
    await run(signal,snapshot())
    await expect(authorizeHardware({action:"keil.enter_debug",globalMode:"full",rules:{version:1,never:["keil.flash"]}},
      signal,true,{},async()=>snapshot())).rejects.toThrow(/禁止烧录/)
    expect(grant).toHaveBeenCalledTimes(1)
    expect((await run(signal,snapshot())).confirmed).toBe(true)
  })
  it("相同任务的新固件与连续调试复用，跨执行、连接重建或换设备重新确认",async()=>{
    const controller = new AbortController(), s=controller.signal
    const grant = vi.fn(()=> "task" as const)
    setConfirmHandler(grant)
    const e = snapshot()
    expect((await run(s,e)).allowed).toBe(true)
    e.image="b2"
    expect((await run(s,e)).confirmed).toBe(false)
    expect((await run(s,e,"keil.enter_debug")).confirmed).toBe(false)
    e.download=false
    expect((await run(s,e,"keil.debug.control")).confirmed).toBe(false)
    expect(grant).toHaveBeenCalledTimes(1)
    e.connection="session-2"
    expect((await run(s,e,"keil.debug.control")).confirmed).toBe(true)
    e.device="probe-B"
    expect((await run(s,e,"keil.debug.control")).confirmed).toBe(true)
    e.configuration="iap"
    expect((await run(s,e,"keil.debug.control")).confirmed).toBe(true)
    expect((await run(new AbortController().signal,e,"keil.debug.control")).confirmed).toBe(true)
    controller.abort()
    await expect(run(s,e)).rejects.toThrow()
  })
  it("调试许可不能隐含批准下载，设备不明确只能单次确认",async()=>{
    const s = new AbortController().signal
    const events: ConfirmRequest[]=[]
    setConfirmHandler(req=>{ events.push(req); return req.taskGrant ? "task" : true })
    await run(s,{...snapshot(),download:false},"keil.debug.control")
    expect((await run(s,snapshot())).confirmed).toBe(true)
    expect(events[1].checkErase).toBe(true)
    for(let i=0;i<2;i++)await run(s,{...snapshot(),device:""})
    expect(events.map(r=>r.taskGrant)).toEqual([true,true,false,false])
  })
  it("全片擦除逐次询问，禁止规则优先且取消不复用",async()=>{
    const s = new AbortController().signal
    const events: ConfirmRequest[]=[]
    setConfirmHandler(req=>{ events.push(req); return req.checkErase ? "erase" : true })
    for(let i=0;i<2;i++)expect((await run(s,snapshot())).confirmed).toBe(true)
    expect(events.map(v=>v.action)).toEqual(["keil.flash","keil.eraseAll","keil.flash","keil.eraseAll"])
    expect(events.filter(v=>v.action==="keil.eraseAll").every(v=>!v.taskGrant)).toBe(true)
    const restricted=await authorizeHardware({action:"keil.flash",globalMode:"full",rules:{version:1,never:["keil.eraseAll"]}},
      s,true,{},async()=>snapshot())
    expect(restricted.allowed).toBe(false)
    setConfirmHandler(()=>false)
    expect((await run(s,snapshot())).allowed).toBe(false)
  })
  it("确认期间固件改变或撤销任务即停止，任务限制先于硬件取证",async()=>{
    const c = new AbortController(), state=snapshot()
    setConfirmHandler(()=>{state.image="replaced";return "task"})
    await expect(run(c.signal,state)).rejects.toThrow("确认期间")
    const inspect=vi.fn(async()=>state)
    expect((await authorizeHardware({action:"keil.flash",globalMode:"full",taskLimits:{readOnly:true}},c.signal,true,{},inspect)).allowed).toBe(false)
    expect(inspect).not.toHaveBeenCalled()
    setConfirmHandler(()=>{c.abort();return true})
    await expect(run(c.signal,state)).rejects.toThrow()
  })
})
