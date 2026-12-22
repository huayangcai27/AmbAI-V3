import {create} from "zustand"
import {z} from "zod"
import {put,readLocal} from "../store"
import {presets,scenes,type Expression,type Scene} from "../../shared/settings"
import {choose, useSkin} from "../skin"

export const groups=[
 ["我与 A宝",["me","我的资料","account","头像 关于你 个人资料 称呼 职业 专业领域 活跃热力图"],["bot","A宝","sideChat","名字 身份 头像 性格"],["reply","对话与回复","summary","场景选择 先说结论 回复详略 回答长度 说话风格 语气 专业术语 专业程度 质疑程度 时间轴悬浮预览 选中文字快捷操作 自动生成会话标题 自动压缩上下文 回复语言 代码差异 显示模型消耗 真实模型试聊 性格预设 主动建议"],["alerts","工作与提醒","clock","工作日分界 每日简报 简报时间 勿扰开始 勿扰结束 主动程度 收件箱"]],
 ["应用",["general","通用","overview","启动与窗口 开机启动 开机自启 登录启动 关闭窗口时最小化到托盘 后台运行 恢复工作区 操作引导 导入偏好 导出偏好 个人偏好迁移 恢复 窗口"],["appearance","外观与主题","appearance","对话字号 界面缩放 界面字体 密度 紧凑布局 动画效果 猫猫 狗狗 极简 黑 白 跟随系统"],["keys","快捷键","keys","按键 冲突 Ctrl"],["security","权限与安全","shield","执行方式 默认计划模式 授权 隔离"]],
 ["人工智能",["account","账号与模型","globe","登录 退出 内网 外网 API 令牌 额度 模型收藏 检测连接 默认模型 默认思考强度 深度"],["usage","用量与费用","trace","Token 统计 缓存 请求"],["memory","规则与记忆","memory","知识 项目"],["skills","技能与扩展","skill","MCP Skill"],["learning","后台学习","learning","个人 API 预算 闲时"]],
 ["工程开发",["paths","开发环境","paths","工具路径 Python Keil AC5 编译器 SVN 修复"],["device","设备与调试","chip","仿真 烧录"]],
 ["数据与连接",["storage","存储与清理","archive","缓存 空间 磁盘 删除 保留期限 代码索引"],["svn","SVN","branch","版本管理 目录"],["feishu","飞书","file","协议 需求"],["share","分享与导出","copy","报告 记录"]],
 ["更多",["labs","实验功能","layers","测试 风险"],["support","问题反馈","support","建议 诊断"],["upgrade","软件更新","refresh","版本 渠道"],["about","关于 AmbAI","library","帮助 使用 入门 教程"]]
] as const
type Item=Exclude<typeof groups[number][number],string>
export type SettingsPage=Item[0]
export const pages:Item[]=groups.flatMap(g=>g.slice(1) as Item[]) as Item[]
export const keys={settings:["设置中心","Ctrl+,"],newTask:["新建任务","Ctrl+I"],open:["打开项目","Ctrl+O"],search:["搜索会话","Ctrl+K"],find:["当前页面查找","Ctrl+F"],side:["侧栏","Ctrl+B"],panel:["工作区","Ctrl+Alt+B"],daily:["日常工作台","Alt+1"],split:["分屏研读","Alt+2"],project:["工程搜索","Ctrl+Shift+F"]}
export type Key=keyof typeof keys
export const keyIds=Object.keys(keys) as Key[]
const keyDefaults=Object.fromEntries(keyIds.map(k=>[k,keys[k][1]])) as Record<Key,string>
const time=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const image=z.string().max(150000).regex(/^(?:data:image\/png;base64,[\w+/=]+)?$/)
const sliders=z.array(z.int().min(0).max(2)).length(5)
const text=z.string().max(40)
const config=z.strictObject({
  bio:z.string().max(300),first:z.boolean(),mute:z.boolean(),pet:z.enum(["主题","猫猫","狗狗"]),name:text,job:text,field:z.string().max(100),avatar:image,botAvatar:image,identity:z.string().max(180),
  scene:z.enum(["自动",...scenes]),language:z.enum(["中文","英文","跟随提问"]),
  styles:z.partialRecord(z.enum(scenes),sliders),initiative:z.int().min(0).max(3),boundary:time,brief:z.boolean(),briefTime:time,quietStart:time,quietEnd:time,
  guide:z.enum(["完整引导","智能引导","精简引导"]),timeline:z.boolean(),hover:z.boolean(),diff:z.boolean(),selection:z.boolean(),usage:z.boolean(),autoTitle:z.boolean(),compress:z.boolean().default(true),plan:z.boolean(),
  font:z.enum(["Microsoft YaHei UI","Microsoft YaHei","DengXian","SimSun"]),size:z.int().min(12).max(22),zoom:z.int().min(80).max(130),compact:z.boolean(),motion:z.boolean(),
  shortcuts:z.record(z.enum(keyIds),z.string().regex(/^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?[A-Z0-9,]$/)).refine(v=>new Set(Object.values(v)).size===keyIds.length&&Object.values(v).every(k=>!invalidKey(k))),
  model:z.string().max(150),effort:z.string().max(50),favorites:z.array(z.string().max(150)).max(500),days:z.int().refine(n=>[0,7,30,90,365].includes(n))
})
export function invalidKey(s:string){
  return !/^(Ctrl|Alt)\+/.test(s)||/^(?:Ctrl\+(?:C|X|V|A|Z|Y|S|R|W|P)|Alt\+(?:F|E|V|T|H))$/.test(s)
}
export type Personal=z.infer<typeof config>
export const initial:Personal={bio:"",first:true,mute:true,pet:"主题",name:"",job:"",field:"",avatar:"",botAvatar:"",identity:"",scene:"自动",language:"中文",styles:{},initiative:2,boundary:"04:00",brief:true,briefTime:"08:30",quietStart:"22:00",quietEnd:"08:00",guide:"智能引导",timeline:true,hover:true,diff:true,selection:true,usage:true,autoTitle:true,compress:true,plan:false,font:"Microsoft YaHei UI",size:15,zoom:100,compact:false,motion:true,shortcuts:keyDefaults,model:"",effort:"",favorites:[],days:30}
export const byPage:Partial<Record<SettingsPage,(keyof Personal)[]>>={
  me:["bio","name","job","field","avatar"],bot:["pet","botAvatar","identity"],reply:["first","styles","scene","language","timeline","hover","diff","selection","autoTitle","compress","usage"],
  alerts:["mute","initiative","boundary","brief","briefTime","quietStart","quietEnd"],security:["plan"],general:["guide"],appearance:["font","size","zoom","compact","motion"],keys:["shortcuts"],account:["model","effort","favorites"],storage:["days"]}
const key="personal.v1"
function read(){
 const stored=readLocal(key,{}) as Partial<Personal>|undefined
 const raw:Record<string,unknown>={...initial,...(stored&&typeof stored==="object"?stored:{})}
 if(stored&&typeof stored==="object"&&stored.shortcuts&&typeof stored.shortcuts==="object"){
   // 去 IDE 化后移除旧版本的 IDE 快捷键键位，保留用户其余自定义快捷键。
   const kept=Object.entries(stored.shortcuts as Record<string,unknown>).filter(([k])=>(keyIds as string[]).includes(k))
   raw.shortcuts={...keyDefaults,...Object.fromEntries(kept)}
 }
 const value=config.safeParse(raw)
 return value.success?value.data:initial
}
export const usePersonal=create(()=>({value:read(),undo:undefined as undefined|(()=>void),notice:""}))
export const personal=()=>usePersonal.getState().value
globalThis.window?.addEventListener("storage",e=>{if(e.key==="next."+key){undoStack.length=0;usePersonal.setState({value:read(),undo:undefined,notice:""})}})
const undoStack:(()=>void)[]=[]
export function setPersonal(patch:Partial<Personal>,message="已保存",extra?:()=>void){
 const prev=personal()
 const value=config.parse({...prev,...patch})
 put(key,value)
 const undo=()=>{
   undoStack.pop()
   put(key,prev);usePersonal.setState({value:prev,notice:"已撤销",undo:undoStack.at(-1)});extra?.()
 }
 undoStack.push(undo)
 if(undoStack.length>24)undoStack.shift()
 usePersonal.setState({value,notice:message,undo})
}
export function changeTheme(id:import("../skin").Choice){
 const old=useSkin.getState().choice
 choose(id)
 setPersonal({},"已保存主题",()=>choose(old))
}
export const pack=z.strictObject({version:z.literal(1),settings:config,assistant:z.string().trim().min(1).max(24),theme:z.enum(["cat","dog","black","white","system"])})
export function styleOf(scene:Scene,p=personal()){return p.styles[scene]||p.styles.默认||presets.通俗直接}
export function personality(question:string,review:boolean,bot:string):Expression{
 const p=personal()
 const scene=p.scene!=="自动"?p.scene:review?"方案讨论":/调试|断点|仿真|异常|排查/.test(question)?"调试":/代码|修改|修复|重构/.test(question)?"代码修改":/方案|设计|讨论/.test(question)?"方案讨论":"日常交流"
 const {name,job,field,identity,language,initiative,bio,first}=p
 return {compress:p.compress,bio,first,name,job,field,identity,bot:bot.slice(0,40),language,scene,values:styleOf(scene),initiative}
}
export function natural(text:string){
 const s=text.trim().replace(/\s+/g,"").replace(/[。！!]+$/,"").replace(/^(请|帮我|请帮我|以后|把|将|设置为|设置：|请把)+/,"")
 const theme=s.match(/^(?:主题)?(?:切换到|切换|换成|调成|改成|改为|用|设为)(松墨猫猫|暖杏狗狗|极简白|极简黑|跟随系统)(?:主题)?$/)
 if(theme){changeTheme((["cat","dog","white","black","system"] as const)[["松墨猫猫","暖杏狗狗","极简白","极简黑","跟随系统"].indexOf(theme[1])]);return true}
 const font=s.match(/^(?:对话|聊天)?字号(?:改为|调整到|改成|调到|设为)(1[2-9]|2[0-2])(?:px)?$/)
 if(font){setPersonal({size:Number(font[1])},"对话字号已改为 "+font[1]);return true}
 const toggle=s.match(/^(打开|开启|关闭)(动画|动效|时间轴|会话时间轴|每日简报|选中文字快捷操作)$/)
 if(toggle){const k=toggle[2].includes("时间轴")?"timeline":toggle[2]==="每日简报"?"brief":toggle[2].startsWith("选中")?"selection":"motion"
  setPersonal({[k]:toggle[1]!=="关闭"},toggle[2]+"已"+toggle[1]);return true}
 return replyCommand(s)
}
// 对话与设置框共用完整短语匹配，不能把普通问题中的片段误当作设置指令。
export function replyCommand(text:string,scene:Scene="默认"){
 const v=[...styleOf(scene)]
 let first=personal().first
 const parts=text.trim().replace(/\s+/g,"").replace(/[。！!]+$/,"").split(/[,，、]/)
 for(const part of parts){
   const word=part.replace(/^(?:请|以后|用|回复|回答|说话|风格|改为|改成|要|再|更)+/,"").replace(/(?:一点|一些|点|些)$/,"")
   if(/^(精简|简短|短|简洁|少说)$/.test(word))v[0]=0
   else if(/^(详细|展开|细致)$/.test(word))v[0]=2
   else if(word==="适中")v[0]=1
   else if(/^(轻松|随意|温和)$/.test(word))v[2]=2
   else if(/^(自然|直接)$/.test(word))v[2]=0
   else if(/^(专业|正式)$/.test(word))v[2]=1
   else if(/^(多用术语|优先术语)$/.test(word))v[1]=2
   else if(/^(说大白话|大白话|通俗|少用术语)$/.test(word))v[1]=0
   else if(/^(结论优先|先说结论|结论放前)$/.test(word))first=true
   else if(/^(最后说结论|先解释|先分析)$/.test(word))first=false
   else return false
 }
 setPersonal({first,styles:{...personal().styles,[scene]:v}},"已更新"+scene+"回复偏好")
 return true
}
