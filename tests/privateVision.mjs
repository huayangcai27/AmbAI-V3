// 手动测试。无参数不发请求。只使用新生成的非敏感色块和隔离 CLI 目录。
import assert from "node:assert/strict"
import {randomInt} from "node:crypto"
import {once} from "node:events"
import fs from "node:fs"
import http from "node:http"
import {isIPv4} from "node:net"
import path from "node:path"
import {createRequire} from "node:module"
import {crc32,deflateSync} from "node:zlib"
import {build} from "esbuild"

const args=process.argv.slice(2)
const simulated=args.length===1 && args[0]==="--self-test"
if (!simulated && (args.length!==3 || args[0]!=="--authorized-private")) {
  console.error("请显式选择 --self-test 或 --authorized-private <私有 Responses URL> <模型 ID>。默认不会发送。")
  process.exit(2)
}
function privateTarget(raw) {
  const match=/^http:\/\/([0-9.]+):(\d{1,5})\/v1\/responses$/.exec(raw)
  if (!match || !isIPv4(match[1]) || !Number(match[2]) || Number(match[2])>65535 ||
      !/^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(match[1]))
    throw Error("仅接受显式端口的本机或内网 IPv4 地址，无账号、参数或跳转。")
  return new URL(raw)
}
const model=simulated?"fixture-vision":args[2]
if(!/^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(model))throw Error("模型 ID 不符合要求。")
let target=simulated?undefined:privateTarget(args[1])
const palette=[
  ["R",255,0,0],["G",0,184,0],["B",0,0,255],["Y",255,230,0],["K",0,0,0]
]
for(let i=palette.length-1;i>0;i--){
  const j=randomInt(i+1)
  ;[palette[i],palette[j]]=[palette[j],palette[i]]
}
const expected=palette.map(p=>p[0]).join("")
const uint=n=>{const buf=Buffer.alloc(4);buf.writeUInt32BE(n);return buf}
function chunk(type,bytes){
  const body=Buffer.concat([Buffer.from(type),bytes])
  return Buffer.concat([uint(bytes.length),body,uint(crc32(body))])
}
const line=Buffer.concat([Buffer.of(0),...palette.map(p=>Buffer.alloc(96*3,Buffer.from(p.slice(1))))])
const png=Buffer.concat([
  Buffer.from("89504e470d0a1a0a","hex"),
  chunk("IHDR",Buffer.concat([uint(480),uint(96),Buffer.of(8,2,0,0,0)])),
  chunk("IDAT",deflateSync(Buffer.concat(Array(96).fill(line)))),
  chunk("IEND",Buffer.alloc(0))
])

const parent=path.resolve("out/test")
fs.mkdirSync(parent,{recursive:true})
const dir=fs.mkdtempSync(path.join(parent,"private-vision-"))
process.env.CODEX_HOME=path.join(dir,"empty-profile")
fs.mkdirSync(process.env.CODEX_HOME)
fs.mkdirSync(path.join(dir,"attachments"))
const file=path.join(dir,"attachments","test.png")
fs.writeFileSync(file,png)
const bundle=path.join(dir,"adapter.cjs")
await build({entryPoints:["src/main/agentCli.ts"],outfile:bundle,bundle:true,platform:"node",target:"node22",format:"cjs"})
const {AgentCli}=createRequire(import.meta.url)(bundle)
let server
if(simulated){
  for(const blocked of ["http://8.8.8.8:80/v1/responses","https://example.org/v1/responses",
    "http://10.0.0.1:1234/v1/responses?a","http://demo@127.0.0.1:123/v1/responses"])assert.throws(()=>privateTarget(blocked))
  server=http.createServer(async(req,res)=>{
    const chunks=[]
    for await (const part of req)chunks.push(part)
    const input=JSON.parse(Buffer.concat(chunks).toString())
    const image=input.input.flatMap(row=>row.content||[]).find(c=>c.type==="input_image")
    assert.equal(req.headers.authorization,undefined)
    assert.equal(req.headers.cookie,undefined)
    assert.equal(input.model,model)
    assert.ok(png.equals(Buffer.from(image.image_url.split(",")[1],"base64")))
    const message={id:"msg_qa49",type:"message",role:"assistant",status:"completed",
      content:[{type:"output_text",text:expected}]}
    res.writeHead(200,{"content-type":"text/event-stream"})
    for (const event of [
      {type:"response.created",response:{id:"resp_qa49",status:"in_progress"}},
      {type:"response.output_item.done",output_index:0,item:message},
      {type:"response.completed",response:{id:"resp_qa49",status:"completed",output:[message]}}
    ])res.write("event: "+event.type+"\ndata: "+JSON.stringify(event)+"\n\n")
    res.end()
  })
  server.listen(0,"127.0.0.1")
  await once(server,"listening")
  target=privateTarget("http://127.0.0.1:"+server.address().port+"/v1/responses")
}

// 仅本测试进程绑定独立无凭据服务。CLI 到主进程仍通过产品既有的每轮隔离连接。
const send=http.request
let requests=0
http.request=(_destination,options,callback)=>{
  if(++requests!==1 || options.method!=="POST")throw Error("拒绝额外请求。")
  return send(target,{method:"POST",signal:options.signal,agent:false,
    headers:{"content-type":"application/json",accept:"text/event-stream","content-length":options.headers["content-length"]}},callback)
}
try {
  const account={userId:0,name:"isolated",quota:"",tokens:[],tokenId:0,models:[model]}
  const cli=new AgentCli(dir,"",undefined,path.resolve("services"),()=>({account,key:"synthetic-only"}))
  const answer=await cli.run({
    prompt:"Read the five solid blocks from left to right. R=red, G=green, B=blue, Y=yellow, K=black. Return only the five uppercase letters in order.",
    images:[file],choice:{model,effort:""},log:()=>{},signal:AbortSignal.timeout(90000)
  })
  if(requests!==1 || answer.trim().toUpperCase()!==expected)throw Error("未能正确识别样图的五个色块。")
  console.log(simulated?"PASS 回环自检，未调用真实模型":"PASS 私有模型按顺序识别五个随机色块")
} finally {
  http.request=send
  server?.close()
}
