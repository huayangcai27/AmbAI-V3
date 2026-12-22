import {z} from "zod"
import type {App,Rectangle} from "electron"
import type {DesktopPreferences,Mode} from "../shared/agent"
import type {Store} from "./store"

type StartupAPI=Pick<App,"getLoginItemSettings"|"setLoginItemSettings">
const entryName="local.ambai.next.p4.target"
const request=z.union([z.strictObject({}),z.strictObject({
  key:z.enum(["boot","resume","tray"]),enabled:z.boolean()
})])

// 只管理当前用户的固定启动器。版本目录在安装更新时会改变。
export function startup(api:StartupAPI,launcher?:string,enabled?:boolean):Pick<DesktopPreferences,"boot"|"startupIssue"|"unavailable"> {
  if(!launcher)return {boot:false,unavailable:true,startupIssue:"安装版可在登录 Windows 后自动启动。"}
  const options={path:launcher,args:[]}
  const read=()=>api.getLoginItemSettings(options).launchItems.find(item=>
    item.scope==="user" && item.name===entryName && item.path.toLowerCase()===launcher.toLowerCase() && !item.args.length)
  try {
    if(enabled!==undefined){
      api.setLoginItemSettings({...options,name:entryName,openAtLogin:enabled})
    }
    const item=read() // 同步 Windows 任务管理器的禁用状态。
    const boot=!!item?.enabled
    if(item&&!boot)return {boot,startupIssue:"启动项已被 Windows 禁用，请在系统「启动应用」中检查 AmbAI。"}
    if(enabled!==undefined&&enabled!==boot)return {boot,startupIssue:"Windows 未保存开机启动设置，请检查系统启动项。"}
    return {boot}
  }catch{
    return {boot:false,unavailable:true,startupIssue:"无法核对 Windows 启动项，请检查系统策略后重试。"}
  }
}

export function desktopSettings(store:Store,api:StartupAPI,launcher:string|undefined,raw:unknown,changeTray:(v:boolean)=>void):DesktopPreferences{
  const r=request.parse(raw)
  let boot:boolean|undefined
  if("key" in r){
    if(r.key==="boot")boot=r.enabled
    else {
      const old=store.get("desktop.tray",false)
      if(r.key==="tray")changeTray(r.enabled)
      try{store.set("desktop."+r.key,r.enabled)}
      catch(e){if(r.key==="tray")changeTray(old);throw e}
    }
  }
  return {...startup(api,launcher,boot),tray:store.get("desktop.tray",false),resume:store.get("desktop.resume",true)}
}

export type Position={bounds:Rectangle;maximized:boolean}
export type Layout={first:Mode;active:Mode;main:Position;second?:Position}

// 显示器拔掉或 DPI 改变后，保证窗口标题栏仍能操作。
export function fitBounds(bounds:Rectangle,area:Rectangle){
  const width=Math.min(area.width,Math.max(660,bounds.width))
  const height=Math.min(area.height,Math.max(480,bounds.height))
  return {width,height,
    x:Math.min(area.x+area.width-width,Math.max(area.x,bounds.x)),
    y:Math.min(area.y+area.height-height,Math.max(area.y,bounds.y))}
}
