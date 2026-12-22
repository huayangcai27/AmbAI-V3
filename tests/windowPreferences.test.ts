import {describe,it,expect,vi} from "vitest"
import type {App} from "electron"
import {startup,fitBounds} from "../src/main/windowPreferences"

describe("Windows 启动与窗口",()=>{
  const launcher="C:\\AmbAI\\AmbAI.exe"
  const name="local.ambai.next.p4.target"
  function adapter(){
    const item={path:launcher,args:[],scope:"user",name,enabled:true}
    const read=vi.fn(()=>({launchItems:[item]}))
    const write=vi.fn()
    return {item,read,write,api:{getLoginItemSettings:read,setLoginItemSettings:write} as unknown as App}
  }
  it("绑定稳定启动器并回读，不修改测试或开发版启动项",()=>{
    const {api,write,read}=adapter()
    expect(startup(api,undefined,true).unavailable).toBe(true)
    expect(write).not.toHaveBeenCalled()
    expect(startup(api,launcher,true)).toEqual({boot:true})
    expect(write).toHaveBeenCalledWith({path:launcher,args:[],name,openAtLogin:true})
    read.mockReturnValue({launchItems:[]})
    expect(startup(api,launcher,false)).toEqual({boot:false})
    expect(write).toHaveBeenLastCalledWith({path:launcher,args:[],name,openAtLogin:false})
  })
  it("区分被系统禁用、其他启动器和保存失败",()=>{
    const {api,item,write}=adapter()
    item.enabled=false
    expect(startup(api,launcher).startupIssue).toContain("禁用")
    expect(write).not.toHaveBeenCalled()
    item.enabled=true
    item.path="C:\\Other\\AmbAI.exe"
    expect(startup(api,launcher)).toEqual({boot:false})
    expect(startup(api,launcher,true).startupIssue).toContain("未保存")
  })
  it("窗口可在负坐标屏幕恢复，拔屏后能看见标题栏",()=>{
    const last={x:-1680,y:150,width:1280,height:860}
    expect(fitBounds(last,{x:-1920,y:0,width:1920,height:1080})).toEqual(last)
    expect(fitBounds(last,{x:0,y:0,width:1100,height:740})).toEqual({x:0,y:0,width:1100,height:740})
  })
})
