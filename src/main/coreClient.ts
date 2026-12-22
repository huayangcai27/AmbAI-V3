import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createInterface } from "node:readline"
import path from "node:path"
import fs from "node:fs"

type Request={ok:(value:any)=>void;reject:(e:Error)=>void;dispose:()=>void}
export class CoreClient {
  private child?:ChildProcessWithoutNullStreams
  private ready?:Promise<void>
  private pending=new Map<string,Request>()
  private heartbeat?:ReturnType<typeof setInterval>
  private timer?:ReturnType<typeof setTimeout>
  private closed=false
  private attempts=0
  private healthy=false
  epoch=0
  message="核心尚未就绪"
  owners=new Map<string,string>()
  constructor(private exe:string,private data:string,private lost:(reason:string)=>void,private locks?:string){}
  get online(){return this.healthy}
  private disconnect(child:ChildProcessWithoutNullStreams,message:string){
    if(this.child!==child)return
    this.healthy=false
    this.ready=undefined
    this.child=undefined
    this.epoch++
    clearInterval(this.heartbeat)
    this.message=message
    for(const r of this.pending.values()){r.dispose();r.reject(Error(message))}
    this.pending.clear()
    this.owners.clear()
    if(child.exitCode===null&&!child.killed)child.kill()
    if(!this.closed){
      this.lost(message)
      // 只重连进程，不重发中断时的请求。
      clearTimeout(this.timer)
      this.timer=setTimeout(()=>void this.connect().catch(()=>{}),Math.min(30000,1000*2**Math.min(5,this.attempts++)))
      this.timer.unref()
    }
  }
  connect(){
    if(this.closed)return Promise.reject(Error("核心已关闭"))
    if(!this.ready)this.ready=this.launch()
    return this.ready
  }
  private async launch(){
    clearTimeout(this.timer)
    fs.mkdirSync(this.data,{recursive:true})
    const child=this.child=spawn(this.exe,["--data-dir",path.resolve(this.data),...(this.locks?["--lock-dir",this.locks]:[])],{
      windowsHide:true,stdio:"pipe",cwd:path.dirname(this.exe),
      env:Object.fromEntries(["SystemRoot","WINDIR","USERPROFILE","LOCALAPPDATA","TEMP","TMP"].map(k=>[k,process.env[k]]))
    })
    const fail=()=>this.disconnect(child,"核心意外退出，已停止派发。重新连接后请核对现场。")
    child.once("exit",fail);child.once("error",fail);child.stdin.on("error",fail);child.stdout.on("error",fail)
    child.stderr.resume()
    createInterface({input:child.stdout}).on("line",line=>{
      if(child!==this.child)return
      try{
        const frame=JSON.parse(line)
        if(frame.event){
          if(frame.operationId){
            if(frame.owner)this.owners.set(frame.operationId,frame.owner)
            else this.owners.delete(frame.operationId)
          }
          return
        }
        const r=this.pending.get(frame.id)
        if(!r)return
        this.pending.delete(frame.id);r.dispose()
        if(frame.error)r.reject(Error(String(frame.error)))
        else r.ok(frame.result)
      }catch{this.disconnect(child,"核心响应格式无效，派发已停止")}
    })
    try {
      const hello=await this.send<{protocol:number}>("hello",{protocol:1},10000)
      if(hello?.protocol!==1)throw Error("核心协议版本不兼容，请核对绿色版文件")
      if(child!==this.child)throw Error(this.message)
      this.healthy=true
      this.message=this.epoch?"核心已重连，请核对中断的操作":"核心在线"
      this.attempts=0
      this.heartbeat=setInterval(()=>void this.send("ping",{},8000).catch(fail),12000)
      this.heartbeat.unref()
    } catch(e){this.disconnect(child,(e as Error).message);throw e}
  }
  private send<T>(method:string,params:object,timeout:number,signal?:AbortSignal):Promise<T>{
    const child=this.child
    if(!child)return Promise.reject(Error(this.message))
    signal?.throwIfAborted()
    return new Promise((ok,reject)=>{
      const id=randomUUID()
      const bytes=JSON.stringify({id,method,params})+"\n"
      // 取消与获锁可能交错，等待 prepare 应答，由调用方释放已获锁的操作。
      const abort=()=>{if(child===this.child)void this.send("cancel",{id},5000).catch(()=>{})}
      const timer=setTimeout(()=>this.disconnect(child,"核心请求超时，未确认的操作需人工核对"),timeout)
      const dispose=()=>{clearTimeout(timer);signal?.removeEventListener("abort",abort)}
      this.pending.set(id,{ok,reject,dispose})
      signal?.addEventListener("abort",abort,{once:true})
      child.stdin.write(bytes)
    })
  }
  async call<T=unknown>(method:string,params:object={},epoch?:number,signal?:AbortSignal){
    if(epoch!==undefined&&epoch!==this.epoch)throw Error("核心已重启，旧执行不能继续")
    await this.connect()
    if(!this.healthy||epoch!==undefined&&epoch!==this.epoch)throw Error(this.message)
    return this.send<T>(method,params,method==="prepare"?40000:20000,signal)
  }
  close(){this.closed=true;clearTimeout(this.timer);if(this.child)this.disconnect(this.child,"核心已关闭")}
}

