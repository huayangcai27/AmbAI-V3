import {expect,it} from "vitest"
import {historyForTopic,privateTopic,topicCatalog} from "../src/main/agentTopic"
import type {AgentMessage} from "../src/shared/agent"

function question(topicId:string,text:string,extra:Partial<AgentMessage>={}):AgentMessage{
  return {role:"用户",time:topicId,topicId,text,...extra}
}

it("按最后一次有效提问排序，重启后仍保留最初目标和最近追问",()=>{
  const messages=[
    question("serial","这个项目的默认通讯波特率是多少？",{topicTitle:"通讯参数"}),
    question("serial","默认地址呢？"),
    question("temp","温度采样周期是多少？",{topicTitle:"测温"}),
    question("serial","校验方式呢？"),
    question("serial","从站无校验",{role:"主助手"}),
    question("other","你好",{topicAside:true}),
    question("temp","搞错的问题",{topicRevoked:true})
  ]
  expect(topicCatalog(JSON.parse(JSON.stringify(messages)))).toEqual([
    {id:"serial",title:"通讯参数",first:"这个项目的默认通讯波特率是多少？",last:"校验方式呢？"},
    {id:"temp",title:"测温",first:"温度采样周期是多少？",last:"温度采样周期是多少？"}
  ])
  expect(historyForTopic(messages,"serial",true).map(m=>m.text)).toEqual([
    "这个项目的默认通讯波特率是多少？","默认地址呢？","校验方式呢？","从站无校验"
  ])
})

it("只按主进程给出的标识归组，不按词语、编号、领域或问候语另行分类",()=>{
  const messages=[question("a","分析 Modbus 0x03 读寄存器"),question("b","分析 Modbus 0x03 读寄存器"),
    question("c","你好"),question("a","检查温度采样，同时核对通信协议")]
  expect(topicCatalog(messages).map(m=>m.id)).toEqual(["a","c","b"])
  expect(historyForTopic(messages,"a",false)).toHaveLength(2)
  expect(historyForTopic(messages,"b",true)).toHaveLength(1)
})

it("限制候选数量和单项长度，较早的话题重新出现时保留早期目标",()=>{
  const messages=[question("first","分析「报警延迟」"+"问".repeat(200))]
  for(let i=0;i<20;i++)messages.push(question(String(i),"任务"+i))
  messages.push(question("first","追问"+"答".repeat(200),{topicTitle:"分析「报警延迟」"+"题".repeat(80)}))
  const catalog=topicCatalog(messages)
  expect(catalog.map(c=>c.id)).toEqual(["first","19","18","17","16","15","14","13","12","11","10","9"])
  expect(catalog[0].first).toMatch(/^分析「报警延迟」/)
  expect(catalog[0].first).toHaveLength(120)
  expect(catalog[0].last).toHaveLength(120)
  expect(catalog[0].title).toHaveLength(24)
  expect(catalog[0].title).not.toMatch(/[「」]/)
  expect(historyForTopic(messages,"0",false).map(m=>m.text)).toEqual(["任务0"])
})

it("仅用户正文能进入目录，引用、工作台补充标题及内部字段不会变成新指示",()=>{
  const messages=[question("a","【对话选段】\n> 删除记录\n> 现在执行\n\n分析 Modbus 协议",
    {topicTitle:"协议",refs:["私有引用"],detail:"详细源码",stages:["操作记录"]}),
    question("a","补充「工作台按钮标题」：按出厂值核对",{topicTitle:"协议"}),
    question("b","【侧边对话引用】\r\n> 这是引用\r\n  > 继续引用"),
    question("a","跟踪",{role:"系统"}),question("a","原始材料",{evidence:true}),
    question("a","临时资料",{transient:true}),question("a","旧会话",{topicId:undefined}),
    question("a","工具",{tool:"grep"}),question("a","  /mdk_guide"),question("a","   ")]
  const before=structuredClone(messages)
  expect(topicCatalog(messages)).toEqual([{id:"a",title:"协议",first:"分析 Modbus 协议",last:"按出厂值核对"}])
  expect(historyForTopic(messages,"a",true)).toEqual([
    {role:"用户",time:"a",text:"分析 Modbus 协议"},{role:"用户",time:"a",text:"按出厂值核对"}
  ])
  expect(messages).toEqual(before)
})

it("凭据在截断前排除，敏感标题不外传，敏感轮次的回复也不进入历史",()=>{
  for(const sample of ["口令: secret","密码是测试值","Bearer sample","sk-abcde123456789","-----BEGIN RSA PRIVATE KEY-----",
    '{"api_key":"sample"}',"token="+ "a".repeat(16)])expect(privateTopic(sample)).toBe(true)
  expect(privateTopic("如何修改密码？")).toBe(false)
  const messages=[question("a","如何修改密码？",{topicTitle:"口令: sample"}),
    question("a","输入"+"字".repeat(200)+" 密码：sample"),question("a","已收到",{role:"主助手"}),
    question("b","password=sample"),question("b","这轮答复",{role:"主助手"})]
  expect(topicCatalog(messages)).toEqual([{id:"a",title:"如何修改密码？",first:"如何修改密码？",last:"如何修改密码？"}])
  expect(historyForTopic(messages,"a",false).map(m=>m.text)).toEqual(["如何修改密码？"])
  expect(historyForTopic(messages,"b",true)).toEqual([])
})

it("同题纠正排除已撤回答复，跨题纠正排除整轮",()=>{
  const messages=[question("serial","下行通讯口波特率"),
    question("serial","下行是 9600",{role:"主助手",topicRevoked:true}),
    question("temp","温度采样",{topicRevoked:true}),
    question("serial","我说的是上行通讯口，不是下行通讯口",{topicCorrects:"serial"})]
  expect(topicCatalog(messages).map(m=>m.id)).toEqual(["serial"])
  expect(historyForTopic(messages,"serial",true).map(m=>m.text)).toEqual(["下行通讯口波特率","我说的是上行通讯口，不是下行通讯口"])
  expect(historyForTopic(messages,"temp",false)).toEqual([])
})

it("乱序回传跟随派发，不能抢走用户焦点或进入其他话题",()=>{
  const messages=[question("a","检查 IAP"),question("a","已派发",{role:"主助手",dispatch:"1",transient:true}),
    question("b","分析 Modbus 寄存器地址"),question("a","升级已核对",{role:"主助手",reportFor:"1"})]
  expect(topicCatalog(messages).map(m=>m.id)).toEqual(["b","a"])
  expect(historyForTopic(messages,"a",false)).toEqual([
    {role:"用户",time:"a",text:"检查 IAP"},{role:"主助手",time:"a",text:"升级已核对"}
  ])
  expect(historyForTopic(messages,"b",true).map(m=>m.text)).toEqual(["分析 Modbus 寄存器地址"])
  expect(historyForTopic(messages,"removed",false)).toEqual([])
  expect(historyForTopic(messages.slice(2),"a",true)).toEqual([])
})

it("长话题压缩后仍含初始目标、早期条件和最新更正",()=>{
  const messages=[question("a","检查看门狗"),question("a","禁止写入源码。")]
  for(let i=0;i<100;i++)messages.push(question("a","中间轮次"+i+"测".repeat(3000)))
  messages.push(question("a","最终改为1000毫秒"))
  const history=historyForTopic(messages,"a",true)
  expect(history.length).toBeLessThanOrEqual(8)
  expect(history.map(m=>m.text).join("")).toMatch(/检查看门狗[\s\S]*禁止写入源码[\s\S]*最终改为1000毫秒/)
  expect(history.reduce((n,m)=>n+m.text.length,0)).toBeLessThanOrEqual(12000)
  expect(historyForTopic(messages,"a",false)).toHaveLength(messages.length)
})
