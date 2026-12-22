import {expect,it} from "vitest"
import {baudLookup,checkComparisonValues,comparisonPair,singleProjectQuestion} from "../src/main/agentComparison"

it("从各自材料按零基下标查表，别的项目恰有相同值不能掩盖汇总错误",()=>{
  const question="能否分别核对并对比甲机和乙机这两个项目的默认通讯波特率，按各自的业务接口列出差异并汇总成报告？"
  const files=new Map([["serial.c",new Map([
    [3,"uint32_t BaudArray[4] = {1200,2400,4800,9600};"],
    [5,"#define UPSTREAM_BAUD_DEFAULT 1"],
    [6,"#define DOWNSTREAM_BAUD_DEFAULT 3"],
    [7,"    config.tx = UPSTREAM_BAUD_DEFAULT;"],
    [8,"    config.rx = DOWNSTREAM_BAUD_DEFAULT;"]
  ])]])
  const lookup=baudLookup(question,files)
  expect(lookup.map(x=>x.value)).toEqual(["2400","9600"])
  expect(checkComparisonValues("甲机 9600\n乙机 2400 和 4800",lookup,"乙机")).toBe(false)
  expect(checkComparisonValues("甲机 9600\n乙机 2400 和 9600",lookup,"乙机")).toBe(true)
  expect(baudLookup("仅看上行默认波特率",files)).toEqual([])
  files.get("serial.c")!.set(12,"#define DOWNSTREAM_BAUD_DEFAULT 2")
  expect(baudLookup(question,files)).toEqual([])
})

it("两份工程分别取证，项目别名不会造成材料错配",()=>{
  const q=singleProjectQuestion("请对比ax.2甲机和ab+乙机这两个项目的默认通讯波特率，按各自的业务接口列出差异。",["ax.2甲机","ab+乙机"])
  expect(q).toContain("默认通讯波特率")
  expect(q).toContain("业务接口")
  expect(q).not.toMatch(/甲机|乙机|差异|对比/)
})
function project(title:string,alias?:string){
  return {title,alias,active:"app",entry:title,root:title,uid:title}
}
const pair=[project("4660","主机甲"),project("4545","温度仪乙")]

it("只匹配明确比较的两个已登记工程，不从引用、相似型号或历史猜测",()=>{
  expect(comparisonPair("请对比 4545 和 4660 的串口",pair)?.map(p=>p.name)).toEqual(["4545","4660"])
  expect(comparisonPair("帮我比较主机甲和温度仪乙的默认参数",pair)?.length).toBe(2)
  expect(comparisonPair("能否分别核对并对比主机甲和温度仪乙这两个项目的默认通讯波特率，按各自的业务接口列出差异并汇总成报告？",pair)?.map(p=>p.name)).toEqual(["主机甲","温度仪乙"])
  expect(comparisonPair("能否分别核对并对比主机甲和温度仪乙的示例？先讨论",pair)).toBeUndefined()
  for(const q of ["不要对比4660和4545","举例对比4660和4545","先讨论，对比4660和4545","请比较14660与4545","对比以下内容\n> 4660 和 4545","4660 和 4545 在哪","对比4660和4545的提示词"]){
    expect(comparisonPair(q,pair)).toBeUndefined()
  }
  expect(comparisonPair("对比4660和4545",[pair[0],{...pair[1],archived:true}])).toBeUndefined()
  expect(()=>comparisonPair("对比4660和4545",[...pair,{...pair[0],root:"副本"}])).toThrow("重复")
})
