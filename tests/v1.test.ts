import {describe,it,expect,vi} from "vitest"
import {Learning} from "../src/main/learning"
import {inWindow} from "../src/shared/learning"
import {productOrder,keilView} from "../src/shared/keil"
import type {Store} from "../src/main/store"
import type {Project} from "../src/shared/types"
import {buildProduct} from "../src/main/productBuild"
import {build} from "../src/main/build"
vi.mock("../src/main/build",()=>({build:vi.fn(),buildKey:async()=>"same",trustKey:()=>"same",validateTarget:vi.fn(),validateBuild:vi.fn()}))

const device="AT32F423CCT7"
const project=()=>({
  active:"a",targets:[
    {id:"a",backend:"AC5",device,flashOrigin:0x08004000,flashLength:0x3c000},
    {id:"i",backend:"AC5",device,flashOrigin:0x08000000,flashLength:0x3000},
    {id:"g",backend:"GCC",device}],
  product:{chip:device,bindings:[{role:"app",targetId:"a"},{role:"iap",targetId:"i"}]}
} as unknown as Project)
describe("产品联编",()=>{
  it("旧清单只读，活动目标不改变固件顺序，拒绝缺段与重叠",()=>{
    const old=project(),p=keilView(old)
    expect(old.targets).toHaveLength(3)
    expect(productOrder(p).map(t=>t.id)).toEqual(["i","a"])
    p.active="i"
    expect(productOrder(p).map(t=>t.id)).toEqual(["i","a"])
    expect(()=>productOrder({...p,targets:p.targets.slice(1)})).toThrow()
    p.targets[1].flashLength=0x5000
    expect(()=>productOrder(p)).toThrow(/冲突/)
  })
  it("独立 APP 只构建一次",()=>{
    const p=keilView(project())
    p.targets=p.targets.slice(0,1)
    p.product!.bindings=p.product!.bindings.slice(0,1)
    expect(productOrder(p).map(t=>t.id)).toEqual(["a"])
  })
  it("IAP 构建失败不会发起 APP",async()=>{
    const record=vi.fn()
    vi.mocked(build).mockResolvedValueOnce({passed:false} as Awaited<ReturnType<typeof build>>)
    const job={p:keilView(project()),emit:vi.fn(),trustedKey:"same",signal:new AbortController().signal}
    await buildProduct(job as unknown as Parameters<typeof buildProduct>[0],{record,lastBuild:vi.fn()} as unknown as Store,"build")
    expect(build).toHaveBeenCalledTimes(1)
    expect(vi.mocked(build).mock.calls[0][0].p.active).toBe("i")
    expect(record).toHaveBeenCalledTimes(1)
  })
})
describe("个人 API 学习",()=>{
  const at=(d:number,h:number)=>new Date(2026,11,d,h)
  const plan={start:"23:00",end:"06:00",enabled:true,model:"p",material:"待整理资料",daily:1,monthly:2,dailyCents:200,monthlyCents:3000,estimateCents:30}
  function setup(){
    const m=new Map<string,unknown>()
    const store={get:(k:string,d:unknown)=>m.get(k)??d,set:(k:string,v:unknown)=>m.set(k,v)}
    const account={external:true,baseUrl:"https://personal.invalid",models:["p"]}
    const ask=vi.fn(async()=>"已整理")
    const create=()=>new Learning(store as unknown as Store,()=>account,ask,()=>false)
    return {s:create(),create,account,ask}
  }
  it("仅汇总个人学习回执，未返回缓存时保持未知，清除材料后仍可核账",async()=>{
    const {s,create,ask}=setup()
    ask.mockImplementationOnce((...args:unknown[])=>{
      const report=args[3] as (u:{input:number;output:number})=>void
      report({input:23,output:7})
      return Promise.resolve("一")
    })
    await s.command({action:"save",plan})
    await s.tick(at(1,23))
    await s.command({action:"save",plan:{...plan,material:"二"}})
    await s.tick(at(2,1))
    await s.command({action:"clear"})
    const state=await create().command({action:"read"})
    expect(state.attempts).toHaveLength(2)
    expect(state.usage).toEqual({month:"2026-12",reported:1,input:23,output:7,cached:undefined})
    expect(state.material).toBe("")
  })
  it("按原单价累计预算，重启与修改计划不会释放已占用金额",async()=>{
    const {s,create,ask}=setup()
    const first={...plan,monthlyCents:35}
    await s.command({action:"save",plan:first})
    await s.tick(at(1,23))
    const second=create()
    await second.command({action:"save",plan:{...first,material:"新增资料",estimateCents:6}})
    await second.tick(at(2,1))
    expect(ask).toHaveBeenCalledTimes(1)
    expect((await second.command({action:"read"})).status).toMatch(/预计费用/)
    await second.tick(new Date(2027,0,1,1))
    expect(ask).toHaveBeenCalledTimes(2)
  })
  it("跨午夜，在结束时停止",()=>{
    expect([22,23,0,5,6].map(h=>inWindow(at(1,h),plan.start,plan.end))).toEqual([false,true,true,true,false])
  })
  it("切换到公司模型或不同端点一律暂停，恢复后去重，清除不重置额度",async()=>{
    const {s,create,account,ask}=setup()
    account.external=false
    await expect(s.command({action:"save",plan})).rejects.toThrow(/个人 API/)
    account.external=true
    await s.command({action:"save",plan})
    account.external=false
    await s.tick(at(1,23))
    account.external=true
    const url=account.baseUrl
    account.baseUrl="https://other.invalid"
    await s.tick(at(1,23))
    expect(ask).not.toHaveBeenCalled()
    account.baseUrl=url
    await s.tick(at(1,23))
    await create().tick(at(2,1))
    expect(ask).toHaveBeenCalledTimes(1)
    await s.command({action:"clear"})
    expect((await s.command({action:"read"})).result).toBeUndefined()
    await s.command({action:"save",plan:{...plan,material:"更新"}})
    await s.tick(at(1,23))
    expect(ask).toHaveBeenCalledTimes(1)
    await s.tick(at(2,1))
    await s.command({action:"save",plan:{...plan,material:"第二次更新"}})
    await s.tick(at(3,1))
    expect(ask).toHaveBeenCalledTimes(2)
  })
})
