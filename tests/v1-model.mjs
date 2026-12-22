// 隔离真实账号验收。仅普通对话，不打开工程，不打印账号、凭据或回答正文。
import {startDesktop} from "./desktop.mjs"
import path from "node:path"
import fs from "node:fs"
import assert from "node:assert/strict"
import {setTimeout as delay} from "node:timers/promises"
if(!process.argv[2] || process.argv[3]!=="--interactive")throw Error("请指定专用验证目录并显式选择 --interactive")
const base=fs.realpathSync(process.argv[2])
for(const code of ["4545","4660"])assert.ok(fs.existsSync(path.join(base,code+".json")))
const profile=fs.mkdtempSync(path.join(base,"model-test-"))
const desktop=()=>startDesktop({profile,report:profile,fixture:false,welcome:true,mode:"agent"})
let a=await desktop()
try{
  const ready=()=>a.page.evaluate(async()=>{
    const catalog=await window.ambai.call("agentCatalog",{},"")
    return !!catalog.company && !!catalog.available && !!catalog.account?.models?.length
  })
  await a.page.locator(".agent-workbench").waitFor({timeout:20000})
  await a.app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setTitle("AmbAI · P5 隔离联调"))
  console.log("P5 login window ready")
  if(process.argv.includes("--login-input")){
    let line=""
    for await (const input of process.stdin)line+=input
    const login=JSON.parse(line)
    line=""
    try{
      const state=await a.page.evaluate(async ([data,chooseFirst])=>{
        try {
          let result=await window.ambai.call("agentAccount",{action:"login",...data},"")
          if(result==="2fa")return "2fa"
          if(!result?.models?.length && !result?.tokenId && result?.tokens?.length){
            const test=result.tokens.filter(t=>/^(?:ambai[-_ ]?)?(?:test|qa|测试)$/i.test(t.name.trim()))
            if(test.length===1)result=await window.ambai.call("agentAccount",{action:"refresh",tokenId:test[0].id},"")
            else if(chooseFirst)result=await window.ambai.call("agentAccount",{action:"refresh",tokenId:result.tokens[0].id},"")
            else return "selection required"
          }
          if(result?.models?.length)return "ready"
          if(!result?.tokens?.length)return "no active entries"
          return /没有可用模型/.test(result.warning)?"empty model list":"gateway permission or format error"
        }catch(e){
          const detail=String(e)
          return /连接|访问|网络|超时/.test(detail)?"network":/密码|账号/.test(detail)?"login refused":"unavailable"
        }
      },[login,process.argv.includes("--choose-first")])
      console.log("Account status",state)
      if(state==="selection required"){await a.page.reload();await a.page.locator(".agent-workbench").waitFor()}
      if(!["ready","2fa","selection required"].includes(state))throw Error("测试会话未取得可用模型")
    }finally{login.password=""}
  }
  const end=Date.now()+600000
  while(!(await ready())){
    if(Date.now()>=end)throw Error("未在验证窗口登录")
    await delay(5000)
  }
  console.log("PASS logged in, account model available")
  const model=await a.page.evaluate(async alternate=>{
    const catalog=await window.ambai.call("agentCatalog",{},"")
    if(!alternate)return catalog.defaultModel
    const ids=catalog.models.map(x=>x.id).filter(x=>x!==catalog.defaultModel)
    return ids.find(x=>/^deepseek-flash$/i.test(x))||ids.find(x=>/^gpt-/i.test(x))||ids[0]
  },process.argv.includes("--alternative"))
  assert.ok(model,"没有其他可选模型")
  console.log("P5 state selected",/^(deepseek-flash|gpt-6\.[123]-(sol|astra|terra))$/i.test(model)?model:"other")
  const message={text:"仅回答数字，17 加 26 等于多少？",correct:false,options:{model,effort:"",review:false,isolated:false},attachments:[],selections:[],refs:[]}
  const send=payload=>a.page.evaluate(async d=>(await window.ambai.call("agentSend",d,"")).id,payload)
  const id=await send(message)
  assert.equal(await send({...message,id,text:"仅回答数字，上一题的结果加 1 等于多少？"}),id)
  let validated=false
  for(let i=0;i<120;i++){
    await delay(1500)
    const result=await a.page.evaluate(async id=>{
      const t=await window.ambai.call("agentTask",{id},"")
      const answers=t.messages.filter(m=>m.role==="主助手"&&!m.evidence&&!m.transient).map(m=>m.text)
      const error=t.messages.filter(m=>m.role==="系统").at(-1)?.text||""
      const kind=["格式","登录","模型","连接","超时","权限","额度","中断","失败"].find(x=>error.includes(x))||"other"
      return {kind,count:answers.length,status:t.status,pending:t.queued,ok:answers[0]?.includes("43")&&answers[1]?.includes("44"),calls:t.usage?.calls,missing:t.usage?.missing}
    },id)
    if(result.status==="running"||result.pending)continue
    console.log("P5 state",result.status,"reported turns",result.calls,"missing",result.missing,"answers",result.count,"diagnostic",result.kind)
    assert.ok(result.status==="done" && result.ok)
    validated=true
    console.log("PASS real answer, followup and queue")
    break
  }
  const finished=await a.page.evaluate(async id=>(await window.ambai.call("agentTask",{id},"")).status==="done",id)
  assert.ok(validated&&finished)
  await a.done()
  a=await desktop()
  await a.page.locator(".agent-workbench").waitFor({timeout:20000})
  assert.ok(await ready())
  assert.ok(await a.page.evaluate(async name=>(await window.ambai.call("agentCatalog",{},"")).models.some(x=>x.id===name),model))
  console.log("PASS account restored on restart")
}finally{
  try{
    const cleared=await a.page.evaluate(async()=>{
      await window.ambai.call("agentAccount",{action:"logout"},"")
      return !(await window.ambai.call("agentCatalog",{},"")).account
    })
    console.log("P5 logout",cleared)
  }finally{await a.done()}
}
