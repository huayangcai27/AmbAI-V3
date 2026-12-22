import { expect, it } from "vitest"
import type { Project } from "../src/shared/types"
import type { Store } from "../src/main/store"
import { verifiedCache,invalidateVerified } from "../src/main/agentVerifiedCache"

function fixture(){
  const db=new Map<string,unknown>()
  const store={key:()=>"project",get:(key:string,other:unknown)=>db.get(key)??other,
    set:(key:string,value:unknown)=>db.set(key,value)} as unknown as Store
  const p={entry:"project",active:"APP"} as Project
  const lines=new Map([[1,"void load_defaults(void)"],[2,"{"],[3,"Param.md_addr = 21;"],[4,"}"]])
  const facts={text:"serial.c",revisions:{"serial.c":"one"},scopeFingerprint:"source",cached:true,
    citedLines:new Map([["serial.c",lines]])}
  const query=(scope="account",text="默认站号是多少？",data=facts)=>verifiedCache(store,p,scope,data,text)!
  return {store,p,query,facts}
}
const answer="出厂默认站号为 21。"
it("隔离账号和目标，切回时保留同一工程下其他范围的证据",()=>{
  const {query,p,facts}=fixture()
  expect(query().confirm(answer)?.value).toBe(21)
  expect(query("other").lookup()).toBeUndefined()
  query("other").confirm(answer)
  p.active="IAP"
  expect(query().lookup()).toBeUndefined()
  query().confirm(answer)
  p.active="APP"
  expect(query().lookup()?.hit).toBe("answer")
  expect(query("account","默认设备地址是多少").lookup()?.hit).toBe("fact")
  expect(query("account",undefined,{...facts,scopeFingerprint:"changed"}).lookup()).toBeUndefined()
  expect(query("account",undefined,{...facts,cached:false}).lookup()).toBeUndefined()
  expect(query("account",undefined,{...facts,revisions:{"serial.c":"two"}}).lookup()).toBeUndefined()
})
it("更新或更正期间的旧请求不能回填，即使另一会话已写入新答案",()=>{
  const {query,store,p}=fixture()
  const old=query()
  old.confirm(answer)
  const hit=old.lookup()!
  const fresh=query()
  fresh.refresh()
  expect(query().lookup()).toBeUndefined()
  expect(fresh.confirm(answer)?.value).toBe(21)
  expect(old.confirm(answer,hit.hit)).toBeUndefined()
  expect(old.confirm(answer)).toBeUndefined()
  invalidateVerified(store,p)
  expect(fresh.confirm(answer)).toBeUndefined()
  expect(query().lookup()).toBeUndefined()
})
it("拒绝错误数值、现场值和缺乏上下文的追问",()=>{
  const {query}=fixture()
  expect(query().confirm("从站地址 22。")).toBeUndefined()
  expect(query().lookup()).toBeUndefined()
  expect(query("account","当前板上站号是多少？")).toBeUndefined()
  expect(query("account","那 COM2 呢？")).toBeUndefined()
})

