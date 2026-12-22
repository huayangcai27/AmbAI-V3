import {it,expect} from "vitest"
import {verifiedCache,factBook,matchingNote} from "../src/main/agentVerifiedCache"
import {uncertainRows} from "../src/main/agentFacts"
import type {FactCandidate} from "../src/main/agentRoles"
import type {Project} from "../src/shared/types"
import type {Store} from "../src/main/store"

const question="下行等待超时 BUS_WAIT_MS 是多少？"
const note:FactCandidate={kind:"static",key:"下行等待超时",value:"500",unit:"ms",answer:"下行等待超时为 500 毫秒。",
 aliases:["下行等待超时时间是多少？","上行等待超时时间是多少？","板上实际超时是多少？","bus_wait_ms 是多少？"],
 sources:[{file:"comm.h",line:1}]}
function fixture(line="#define BUS_WAIT_MS 500"){
 const db=new Map<string,unknown>()
 const store={key:()=>"project",get:(key:string,other:unknown)=>db.get(key)??other,
   set:(key:string,value:unknown)=>db.set(key,value)} as unknown as Store
 const p={entry:"project",active:"app"} as Project
 const facts={text:"comm.h",revisions:{"comm.h":"one"},scopeFingerprint:"version",cached:true,
   citedLines:new Map([["comm.h",new Map([[1,line],[2,"#define QUEUE_COUNT 15"]])]]),uncertain:new Set<string>()}
 const query=(text=question)=>verifiedCache(store,p,"acct",facts,text)
 return {query,book:factBook(store,p,"acct"),facts,store,p}
}
it("不为参数单独写规则，问法、方向、大小写、作用域和停用都受约束",()=>{
 const {query,book,facts,store,p}=fixture()
 expect(query()?.confirm(note.answer,undefined,[note])?.value).toBe("500")
 expect(query()?.lookup()?.hit).toBe("answer")
 expect(query(note.aliases[0])?.lookup()?.hit).toBe("fact")
 for(const a of note.aliases.slice(1))expect(query(a)?.lookup()).toBeUndefined()
 expect(matchingNote(store,p,"other",question)).toBeUndefined()
 const [view]=book.views("version",false)
 expect(view.status).toBe("verified")
 expect(view.body).toContain("comm.h 第 1 行")
 expect(book.views("version",true)[0].status).toBe("conflict")
 facts.scopeFingerprint="changed"
 expect(query()?.lookup()).toBeUndefined()
 expect(book.views("changed",false)[0].status).toBe("stale")
 facts.scopeFingerprint="version"
 book.disable(view.id)
 expect(query()?.lookup()).toBeUndefined()
 expect(query()?.confirm(note.answer,undefined,[note])).toBeUndefined()
})
it("同一轮可记录第二条有来源的静态事实，不拿它回答首问",()=>{
 const {query,book}=fixture()
 const extra:FactCandidate={...note,key:"队列长度",answer:"队列长度为 15。",unit:"",value:"15",sources:[{file:"comm.h",line:2}],aliases:["队列长度是多少？"]}
 query()?.confirm(note.answer,undefined,[note,extra])
 expect(book.views("version",false)).toHaveLength(2)
 expect(query(extra.aliases[0])?.lookup()?.reply.value).toBe("15")
 expect(query()?.lookup()?.reply.value).toBe("500")
})
it("单位冲突、来源缺失、条件赋值和推测均不能命中",()=>{
 for(const n of [{...note,answer:"下行等待超时为 500 秒。"}, {...note,value:"600"},
   {...note,sources:[{file:"comm.h",line:44}]},{...note,kind:"explanation" as const},
   {...note,answer:"下行等待超时可能为 500 毫秒。"}]){
   const {query}=fixture()
   query()?.confirm(note.answer,undefined,[n])
   expect(query()?.lookup()).toBeUndefined()
 }
 const f=fixture("config.bus = 500;")
 expect(f.query()?.confirm(note.answer,undefined,[note])).toBeUndefined()
 const g=fixture()
 g.facts.uncertain.add("comm.h:1")
 expect(g.query()?.confirm(note.answer,undefined,[note])).toBeUndefined()
 expect(uncertainRows("#ifdef A\n#define X 1\n#endif\n#define Y 4\n#define Y 5")).toEqual(new Set([1,2,3,4,5]))
})

it("参数赋值、查表分支和结果齐全时升级为已核实·派生，并合并旧笔记",()=>{
 const db=new Map<string,unknown>()
 const store={key:()=>"project",get:(key:string,other:unknown)=>db.get(key)??other,
   set:(key:string,value:unknown)=>db.set(key,value)} as unknown as Store
 const p={entry:"project",active:"app"} as Project
 const lines=new Map([
   [1,"void load_defaults(void)"],[2,"{"],[3,"SysPara.md_baud = 5;"],[4,"}"],
   [5,"bsp_uart_set_baud_code(COM1, SysPara.md_baud);"],[6,"switch(baud_code)"],
   [7,"case 5:"],[8,"return 38400U;"]
 ])
 const facts={text:"serial.c",revisions:{"serial.c":"one"},scopeFingerprint:"version",cached:true,
   citedLines:new Map([["serial.c",lines]]),uncertain:new Set<string>()}
 const old={key:"主通讯口默认波特率",value:"38400",unit:"bps",answer:"默认通讯波特率为 38400 bps。",time:"2026-01-01T00:00:00.000Z",
   sources:[{file:"serial.c",line:3,digest:"one"},{file:"serial.c",line:7,digest:"one"}],aliases:[],questions:[],code:"ai:old",stamp:"version",generation:"",revision:"",kind:"explanation",target:"app",proof:""}
 const book=factBook(store,p,"acct")
 expect(book.save(old as never)).toBe(true)
 const note:FactCandidate={kind:"explanation",key:"主通讯口默认波特率",value:"38400",unit:"bps",answer:"默认通讯波特率为 38400 bps。",
   aliases:["主串口默认波特率是多少？"],sources:[{file:"serial.c",line:3},{file:"serial.c",line:7}]}
 const cache=verifiedCache(store,p,"acct",facts,"这个项目的主通讯口默认速率是多少？")!
 expect(cache.confirm(note.answer,undefined,[note])?.value).toBe("38400")
 const views=book.views("version",false)
 expect(views).toHaveLength(1)
 expect(views[0].status).toBe("derived")
 expect(views[0].body).toContain("已核实·派生")
})

