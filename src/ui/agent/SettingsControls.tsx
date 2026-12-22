import {create} from "zustand"
import type {DesktopPreferences} from "../../shared/agent"
import {useEffect,useState,type ReactNode} from "react"
import {invoke,useIDE} from "../store"
import {choices,choose,previewTheme,useSkin,type Choice} from "../skin"
import {aspects,levels,presets,scenes,type Scene} from "../../shared/settings"
import {rateText} from "../../shared/modelRates"
import {Art,Hills,Pet,examples,lucideLicense,palette} from "./SettingsArt"
import {replyCommand,initial,personal,pack,styleOf,usePersonal,setPersonal,keys,keyIds,invalidKey,changeTheme,natural,type Key,type Personal,type SettingsPage} from "./personal"
import type {PermissionMode} from "../../shared/permissions"
import {company,openSettings,closeSettings,openTool,perform,renameAssistant,useAgent,reloadCatalog,change,newChat,showInbox} from "./session"
import {StudioAvatar} from "./Studio"
import {ActivityView,Storage} from "./SettingsData"
import {describe} from "./Composer"

export function Row({label,hint,children,reset}:{label:string;hint?:string;children:ReactNode;reset?:keyof Personal}){
 const v=usePersonal(s=>s.value)
 return <div className="ap-row" data-item={label}><div><b>{label}</b>{hint&&<p>{hint}</p>}</div><div className="gs-control">{children}
 {reset&&JSON.stringify(initial[reset])!==JSON.stringify(v[reset])&&<button className="gs-reset" aria-label={"恢复"+label} title="恢复默认值" onClick={()=>setPersonal({[reset]:initial[reset]})}>↺</button>}</div></div>
}
function Toggle({id,label,hint}:{id:keyof Personal;label:string;hint:string}){
 const on=!!usePersonal(s=>s.value[id])
 return <Row label={label} hint={hint} reset={id}><button className="gs-switch" role="switch" aria-label={label} aria-checked={on} onClick={()=>setPersonal({[id]:!on})}/></Row>
}
function Field({id,label,options,hint}:{id:keyof Personal;label:string;options?:readonly string[];hint?:string}){
 const v=usePersonal(s=>s.value[id])
 const clock=["boundary","briefTime","quietStart","quietEnd"].includes(id)
 return <Row label={label} hint={hint} reset={id}>{options?<select aria-label={label} value={String(v)} onChange={e=>setPersonal({[id]:e.target.value})}>{options.map(x=><option key={x}>{x}</option>)}</select>:
 <input aria-label={label} type={clock?"time":"text"} maxLength={id==="identity"?180:id==="field"?100:40} placeholder="选填" value={String(v)} onChange={e=>{if(!clock||e.target.value)setPersonal({[id]:e.target.value})}}/>}</Row>
}
function Avatar({bot=false}:{bot?:boolean}){
 const key=bot?"botAvatar":"avatar"
 const {value}=usePersonal(),skin=useSkin(s=>s.skin)
 const [err,warn]=useState("")
 async function upload(file:File){
  try{
    warn("")
    if(!["image/jpeg","image/png"].includes(file.type)||file.size>8*1024*1024)throw Error("请选择 8 MiB 以内的 PNG 或 JPEG。")
    const image=await createImageBitmap(file),canvas=document.createElement("canvas")
    canvas.width=canvas.height=128
    const w=Math.min(image.width,image.height)
    canvas.getContext("2d")!.drawImage(image,(image.width-w)/2,(image.height-w)/2,w,w,0,0,128,128)
    image.close()
    setPersonal({[key]:canvas.toDataURL()})
  }catch(e){warn(String(e))}
 }
 return <Row label="头像" hint={err||"只在本机显示，导出个人偏好时一同保存。"} reset={key}>
 {bot?<StudioAvatar skin={skin} size={48}/>:value.avatar?<img width={48} height={48} src={value.avatar} alt="头像"/>:<b className="gs-initial">{value.name.slice(0,1)||"我"}</b>}
 <label className="gs-pick">更换头像<input type="file" hidden accept="image/png,image/jpeg" onChange={e=>{const f=e.target.files?.[0];if(f)void upload(f);e.target.value=""}}/></label></Row>
}
function Segment({labels,value,set}:{labels:string[];value:number;set:(n:number)=>void}){
 return <div className="seg">{labels.map((x,i)=><button key={x} aria-pressed={value===i} className={value===i?"sel":""} onClick={()=>set(i)}>{x}</button>)}</div>
}
function Steps({label,labels,value,set}:{label:string;labels:string[];value:number;set:(n:number)=>void}){
 const pct=(i:number)=>(100*i/(labels.length-1))+"%"
 return <div className="slider">
 <div className="rail" style={{"--v":pct(value)} as React.CSSProperties}>{labels.map((l,i)=><i key={l} className={i<=value?"filled":""} style={{left:pct(i)}}/>)}</div>
 <input type="range" min={0} max={labels.length-1} value={value} aria-label={label} aria-valuetext={labels[value]} onChange={e=>set(+e.target.value)}/>
 <div className="ticks">{labels.map((l,i)=><button key={l} style={{left:pct(i)}} className={value===i?"sel":""} onClick={()=>set(i)}>{l}</button>)}</div>
 </div>
}
function Replies(){
 const v=usePersonal(s=>s.value),bot=useAgent(s=>s.assistantName)
 const dog=useSkin(s=>s.skin==="dog")
 const [scene,select]=useState<Scene>(v.scene==="自动"?"默认":v.scene)
 const [index,changePrompt]=useState(0),[instruction,type]=useState(""),[error,warn]=useState("")
 const values=styleOf(scene,v)
 const update=(a?:number[])=>{const styles={...v.styles};if(a)styles[scene]=a;else delete styles[scene];setPersonal({styles})}
 const adjust=(i:number,n:number)=>update(values.map((x,j)=>i===j?n:x))
 const [question,answer,reasons,detail]=examples[index]
 const [length,terms,tone,suggestions,doubt]=values
 const result=tone===1?answer.replace("先别急着烧录。","暂不建议烧录。"):answer
 const reason=reasons[terms]
 const parts=length===0?[result]:v.first?[result,reason]:[reason,result]
 if(length===2||suggestions===2)parts.push(detail)
 if(doubt===2)parts.push("还需要核对实际条件是否与示例一致。")
 const local=(tone===1?(v.first||!length?"结论　":"分析　"):tone===2?"好呀，":"")+parts.join("\n")+(tone===2?" ☕":"")
 const [example,edit]=useState<string>(question)
 const [trial,resultTrial]=useState(""),[busy,lock]=useState(false)
 const model=useAgent(s=>s.catalog)
 async function test(){
   if(!confirm("将当前示例和表达偏好发送到所选模型试聊一次，会消耗模型额度。继续吗？"))return
   lock(true);resultTrial("")
   try{
    const {personality}=await import("./personal")
    const pref=personality(example,false,useAgent.getState().assistantName)
    resultTrial(await invoke("agentStyleTrial",{text:example,expression:{...pref,scene,values},model:v.model||model?.defaultModel||model?.models[0]?.id||"",effort:v.effort}))
   }catch(e){resultTrial(String(e))}finally{lock(false)}
 }
 return <>
 <div className="preview gs-sample" aria-label="本地预览 · 不消耗额度">
 <Hills dog={dog}/>
 <div className="between"><div className="flex pvtitle"><Art name="Sparkles"/>{bot}的回复预览</div>
 <button className="link" onClick={()=>{const n=(index+1)%examples.length;changePrompt(n);edit(examples[n][0]);resultTrial("")}}><Art name="RefreshCw"/>换个示例</button></div>
 <div aria-live="polite"><div className="chat"><span className="ava">{v.avatar?<img src={v.avatar} alt=""/>:"我"}</span><div className="bubble q">{question}</div></div>
 <div className="chat"><span className="ava cat">{v.botAvatar?<img src={v.botAvatar} alt=""/>:<Pet dog={v.pet==="主题"?dog:v.pet==="狗狗"}/>}</span><div className="bubble">{local}</div></div></div>
 </div>
 <div className="between modegroup"><h2>回复偏好</h2><small>{scene==="默认"?"全局 A宝 与项目专属 A宝 共用":"正在调整 · "+scene}</small></div>
 <div className="rowbox">
 <Row label="说话风格" hint="调整回答的语气和措辞"><Segment labels={levels[2]} value={tone} set={n=>adjust(2,n)}/></Row>
 <Row label="回复详略" hint="从一句话结论到完整的分析过程"><Steps label="回复详略" labels={levels[0]} value={length} set={n=>adjust(0,n)}/></Row>
 <Row label="专业术语" hint="选择解释技术问题时的用词"><Steps label="专业术语" labels={["少用","适量","优先"]} value={terms} set={n=>adjust(1,n)}/></Row>
 <Toggle id="first" label="先说结论" hint="先告诉我结果，再解释原因"/>
 </div>
 <form className="flex prompt" onSubmit={e=>{e.preventDefault();if(replyCommand(instruction,scene)){type("");warn("")}else warn("请试试「说大白话」「回复详细些」或「先说结论」。")}}>
 <Art name="WandSparkles"/><input className="fill" value={instruction} onChange={e=>type(e.target.value)} placeholder={"告诉"+bot+"你的偏好，比如「以后回复简短些」"} aria-label="用一句话调整偏好"/><button aria-label="应用偏好" className="mainbtn"><Art name="ArrowUp"/></button></form>
 {error&&<p role="alert">{error}</p>}
 <details><summary>更多对话设置</summary>
 <div className="rowbox">
 <Field id="scene" label="场景选择" hint="自动根据问题选择，也可固定使用一种场景。" options={["自动",...scenes]}/>
 <div className="gs-filter">{scenes.map(k=><button key={k} aria-pressed={scene===k} onClick={()=>{select(k);resultTrial("")}}>{k}</button>)}</div>
 <Row label="性格预设" hint={scene!=="默认"&&!v.styles[scene]?"沿用默认，调整后仅此场景生效。":"滑块只改变表达，不影响工程权限。"}>
 <select aria-label="性格预设" value={Object.keys(presets).find(k=>String(presets[k as keyof typeof presets])===String(values))||""} onChange={e=>update(presets[e.target.value as keyof typeof presets])}><option value="" disabled>自定义</option>{Object.keys(presets).map(k=><option key={k}>{k}</option>)}</select>
 <button onClick={()=>update()}>{scene==="默认"?"恢复默认":"沿用默认"}</button></Row>
 {[3,4].map(i=><Row label={aspects[i]} key={i}><Steps label={aspects[i]} labels={levels[i]} value={values[i]} set={n=>adjust(i,n)}/></Row>)}
 <details><summary>真实模型试聊 · 消耗额度</summary><p>只发送下方问题与本页场景的资料和偏好，不读取工程，不写入会话。</p>
 <Row label={v.model||model?.defaultModel||"服务默认模型"}><input aria-label="试聊问题" value={example} maxLength={500} onChange={e=>edit(e.target.value)}/><button disabled={busy||!model?.models.length||!example.trim()} onClick={test}>{busy?"等待回复…":"试聊一次"}</button></Row><p>{trial}</p></details>
 <Field id="language" label="回复语言" options={["中文","英文","跟随提问"]}/>
 
 <Toggle id="autoTitle" label="自动生成会话标题" hint="按第一条消息命名，关闭时显示新对话。"/>
 <Toggle id="compress" label="自动压缩上下文" hint="长消息超出对话预算时，保留开头和结尾。关闭后只带入最近能完整容纳的消息，原对话不变。"/>
 <Toggle id="timeline" label="会话时间轴" hint="在多轮对话旁显示定位刻度。"/>
 <Toggle id="hover" label="时间轴悬浮预览" hint="鼠标移到刻度时显示问题与回答。"/>
 <Toggle id="selection" label="选中文字快捷操作" hint="引用文字或在侧边提问。"/>
 <Toggle id="diff" label="对话内显示代码差异" hint="关闭时仍保留改动数量和审阅界面。"/>
 <Toggle id="usage" label="显示模型消耗" hint="显示模型价格和推理用量。"/>
 </div></details></>
}
export function ThemeGallery(){
 const choice=useSkin(s=>s.choice)
 useEffect(()=>()=>previewTheme(),[])
 return <div className="gs-themes" data-item="主题">{(Object.keys(choices) as Choice[]).map((k,slot)=>{
 const id=k==="system"?matchMedia("(prefers-color-scheme:dark)").matches?"black":"white":k
 return <button key={k} data-skin-choice={k} aria-pressed={choice===k} onMouseEnter={()=>previewTheme(k)} onMouseLeave={()=>previewTheme()} onClick={()=>changeTheme(k)}>
 <span className="thumb" style={{"--b":palette[slot][0],"--p":palette[slot][1],"--j":palette[slot][2],"--bubble":palette[slot][3]} as React.CSSProperties}>
 <span><b>AmbAI</b><i/><i/><i/><i/></span><span><em/><i/><code>{"int main(void) {\n  run();\n}"}</code><i/></span></span>
 <span className="gs-mini" data-preview={id}><i/><span><StudioAvatar skin={id} size={19} preview/><code>int main()</code><em/><small/></span></span><span className="between">{choices[k]}{choice===k&&<Art name="CircleCheck"/>}</span></button>})}</div>
}
export function Models(){
 const cat=useAgent(s=>s.catalog),v=usePersonal(s=>s.value)
 const [msg,note]=useState(""),[busy,lock]=useState(false)
 const rows=cat?.models||[],model=rows.find(m=>m.id===(v.model||cat?.defaultModel))
 async function check(){
  lock(true);note("")
  try{const info=await company({action:"refresh"});note(info&&info!=="2fa"?info.warning||"已获取 "+info.models.length+" 个可用模型。":"连接未就绪，请检查账号。")}
  catch(e){note(String(e))}finally{lock(false)}
 }
 function sort(ids:string[]){setPersonal({favorites:ids},"已更新收藏",()=>perform(reloadCatalog));perform(reloadCatalog)}
 return <>
 <Row label={"可用模型 · "+rows.length} hint={msg||"刷新模型目录，不调用模型生成回答。"}><button disabled={busy||!cat?.account} onClick={check}>{busy?"正在检测…":"检测连接"}</button></Row>
 <Row label="默认模型" hint="仅用于新任务，当前会话在输入框旁设置。" reset="model"><select aria-label="默认模型" value={v.model} onChange={e=>setPersonal({model:e.target.value,effort:""})}><option value="">服务默认</option>{v.model&&!model&&<option disabled value={v.model}>{v.model} · 不可用</option>}{rows.map(m=><option key={m.id}>{m.id}</option>)}</select></Row>
 {v.model&&!model&&<p role="alert">当前账号没有这个模型，请重新选择默认模型。</p>}
 <Row label="默认思考强度" hint="上下文容量由服务决定，当前目录未提供。" reset="effort"><select aria-label="默认思考强度" value={v.effort} onChange={e=>setPersonal({effort:e.target.value})}><option value="">默认</option>{model?.efforts.map(e=><option key={e} value={e}>{describe(e)}</option>)}</select></Row>
 <details><summary>模型收藏、排序与单价</summary>{rows.map(m=>{
 const pos=v.favorites.indexOf(m.id)
 return <Row key={m.id} label={m.id} hint={rateText(cat?.account?.rates,m.id)||"单价未知"}>
 {pos>0&&<button onClick={()=>sort([m.id,...v.favorites.filter(f=>f!==m.id)])}>置顶</button>}
 <button onClick={()=>sort(pos<0?[...v.favorites,m.id]:v.favorites.filter(f=>f!==m.id))}>{pos<0?"收藏":"取消收藏"}</button></Row>})}</details>
 <button onClick={()=>{closeSettings();requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>(".ac-compose textarea")?.focus())}}>回到当前会话</button></>
}
export function chord(e:KeyboardEvent){
 return [e.ctrlKey?"Ctrl":"",e.altKey?"Alt":"",e.shiftKey?"Shift":"",e.key.toUpperCase()].filter(Boolean).join("+")
}
function Shortcuts(){
 const map=usePersonal(s=>s.value.shortcuts)
 const [id,record]=useState<Key>(),[err,warn]=useState(""),[q,query]=useState("")
 function assign(k:Key,v:string){
   const conflict=keyIds.find(x=>x!==k&&map[x]===v)
   if(conflict||invalidKey(v)||!/^[A-Z0-9,]$/.test(v.split("+").at(-1)!)){warn(conflict?"已分配给"+keys[conflict][0]:"请换用 Ctrl 或 Alt 加字母、数字或逗号，避开系统与编辑键。");return}
   setPersonal({shortcuts:{...map,[k]:v}});record(undefined);warn("")
 }
 return <><input type="search" aria-label="搜索快捷键" placeholder="搜索命令或按键" value={q} onChange={e=>query(e.target.value)}/>
 {keyIds.filter(k=>(keys[k][0]+map[k]).toLowerCase().includes(q.toLowerCase())).map(k=><Row key={k} label={keys[k][0]} hint={id===k?err:""}>
 <button aria-label={"录制"+keys[k][0]} onClick={()=>{record(k);warn("")}} onBlur={()=>record(undefined)} onKeyDown={e=>{
   if(id!==k)return
   e.preventDefault();e.stopPropagation()
   if(e.key==="Escape"){record(undefined);return}
   if(!["Control","Alt","Shift"].includes(e.key))assign(k,chord(e.nativeEvent))
 }}>{id===k?"请按组合键":map[k]}</button>
 <button disabled={keys[k][1]===map[k]} onClick={()=>{record(k);assign(k,keys[k][1])}}>恢复</button></Row>)}
 <p>Esc 关闭浮层，Enter 排队发送，Ctrl+Enter 立即纠正，Shift+Enter 换行。</p></>
}
function Transfer(){
 const [error,warn]=useState("")
 const bot=useAgent(s=>s.assistantName),theme=useSkin(s=>s.choice)
 function save(){
   const file=new Blob([JSON.stringify({version:1,settings:personal(),assistant:bot,theme},null,2)],{type:"application/json"})
   const a=document.createElement("a");a.href=URL.createObjectURL(file);a.download="AmbAI-个人偏好.json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)
 }
 async function read(file:File){
  try{
   warn("")
   if(file.size>512000)throw Error()
   const next=pack.parse(JSON.parse(await file.text()))
   if(!confirm("用导入文件替换个人资料、主题和普通偏好？账号、工程与授权保持不变。"))return
   setPersonal(next.settings,"偏好已导入",()=>{renameAssistant(bot);choose(theme);perform(reloadCatalog)})
   renameAssistant(next.assistant);choose(next.theme);perform(reloadCatalog)
  }catch{warn("无法导入。请使用 AmbAI 导出的有效偏好文件。")}
 }
 return <Row label="个人偏好迁移" hint={error||"包含头像、资料与快捷键，不含登录凭据、项目或对话。分享前请核对个人资料。"}><button onClick={save}>导出偏好</button><label className="gs-pick">导入偏好<input type="file" hidden accept=".json" onChange={e=>{if(e.target.files?.[0])void read(e.target.files[0]);e.target.value=""}}/></label></Row>
}
type DesktopKey="boot"|"resume"|"tray"
export const useDesktop=create(()=>({prefs:undefined as DesktopPreferences|undefined,pending:false,error:""}))
let desktopRevision=0
export async function loadDesktop(key?:DesktopKey,enabled?:boolean){
  if(useDesktop.getState().pending&&!key)return
  const ticket=++desktopRevision
  useDesktop.setState({pending:true,error:""})
  try{
    const prefs=await invoke("agentDesktop",key?{key,enabled}:{})
    if(ticket!==desktopRevision)return
    useDesktop.setState({prefs})
  }catch(e){if(ticket===desktopRevision)useDesktop.setState({error:String(e)})}
  finally{if(ticket===desktopRevision)useDesktop.setState({pending:false})}
}
function WindowOptions(){
  const {prefs,pending,error}=useDesktop()
  useEffect(()=>{
    const refresh=()=>void loadDesktop()
    window.addEventListener("focus",refresh)
    return ()=>window.removeEventListener("focus",refresh)
  },[])
  const rows:[DesktopKey,string,string][]=[
    ["boot","开机启动","登录 Windows 时自动打开 AmbAI，更新后仍从桌面版启动。"],
    ["resume","恢复工作区","重新打开上次的窗口与会话。不会执行上次的命令。"],
    ["tray","关闭窗口时最小化到托盘","关闭主窗口后任务继续运行。点击托盘图标返回，右键选择「退出 AmbAI」可完全退出。"]
  ]
  return <>
    <h2>启动与窗口</h2>
    <div className="rowbox">
    {rows.map(([k,label,hint])=><Row key={k} label={label} hint={hint}>
      {k==="boot"&&prefs?.startupIssue&&<small role={prefs.unavailable?"status":"alert"}>{prefs.startupIssue}</small>}
      <button className="gs-switch" role="switch" aria-checked={!!prefs?.[k]} aria-label={label}
        disabled={!prefs||pending||(k==="boot"&&prefs.unavailable)}
        onClick={()=>loadDesktop(k,!prefs?.[k])}/>
    </Row>)}
    </div>
    {error&&<p role="alert">{error} <button onClick={()=>loadDesktop()}>重试</button></p>}
    <h2>操作与偏好</h2>
  </>
}
const MODE_HINTS:Record<PermissionMode,string>={
 ask:"除只读外的构建、写入、烧录、调试等动作逐次弹出确认，默认焦点为取消。",
 auto:"工程内可逆动作自动放行；烧录、进入调试、发布等硬件/外部动作仍需确认。",
 full:"工程内操作自动放行。硬件操作独立授权，发布、回滚等仍需确认。任务限制与项目禁令始终有效。"
}
function PermissionModeControl(){
 const [mode,setMode]=useState<PermissionMode|"">("")
 const [error,warn]=useState(""),[busy,lock]=useState(false)
 useEffect(()=>{invoke("permissionMode",{}).then(r=>setMode(r.mode),e=>warn(String(e)))},[])
 async function pick(next:PermissionMode){
   if(next===mode||busy)return
   lock(true);warn("")
   try{
     const r=await invoke("permissionMode",{mode:next})
     setMode(r.mode)
     window.dispatchEvent(new Event("ambai:permissions"))
   }catch(e){warn(String(e))}finally{lock(false)}
 }
 return <>
 <Row label="全局权限档位" hint={error||(mode?MODE_HINTS[mode]:"正在读取当前档位…")}>
   <div className="seg" role="group" aria-label="全局权限档位">
     {(["ask","auto","full"] as const).map(m=><button key={m} disabled={busy} aria-pressed={mode===m} className={mode===m?"sel":""} data-permission-mode={m} onClick={()=>void pick(m)}>{m==="ask"?"Ask":m==="auto"?"自动":"完全访问"}</button>)}
   </div>
 </Row>
 <p className="ap-note">硬件授权可仅限本次操作，或在确认目标与设备后允许当前任务多轮烧录和调试。全片擦除每次单独确认。</p>
 <p className="ap-note">项目内 <code>.ambai/permissions.json</code> 可按动作细化规则。精确匹配优先，never 始终禁止。未设置规则时使用全局档位，文件损坏时写入需逐项确认。</p>
 </>
}
export function Controls({page}:{page:SettingsPage}){
 const v=usePersonal(s=>s.value),bot=useAgent(s=>s.assistantName),cat=useAgent(s=>s.catalog)
 const host=useIDE(s=>s.host),project=useIDE(s=>s.p)
 const [input,edit]=useState(""),[err,warn]=useState("")
 const [nickname,name]=useState<string>()
 switch(page){
 case "me":return <><Avatar/><Field label="称呼" id="name"/><Field label="职业" id="job"/><Field label="专业领域" id="field"/><Row label="关于你" hint="可以补充工作习惯或常用技术，最多 300 字。" reset="bio"><textarea rows={3} maxLength={300} aria-label="关于你" value={v.bio} placeholder="选填" onChange={e=>setPersonal({bio:e.target.value})}/></Row><p>填写的文字用于个性化回复，将随问题发给你选择的模型。切换模型账号不会改变资料。</p><ActivityView heat/></>
 case "bot":return <><Avatar bot/><Row label="默认形象" hint={v.botAvatar?"移除上传的头像后生效。":"也可以单独选择猫猫或狗狗。"} reset="pet"><Segment labels={["跟随主题","猫猫","狗狗"]} value={["主题","猫猫","狗狗"].indexOf(v.pet)} set={i=>setPersonal({pet:(["主题","猫猫","狗狗"] as const)[i]})}/></Row><Row label="助理名称" hint="全局和项目专属助理共用名称，资料和授权各自独立。"><input aria-label="助理名称" maxLength={24} value={nickname??bot} onChange={e=>name(e.target.value)} onBlur={()=>{if(nickname?.trim()&&nickname.trim()!==bot){setPersonal({},"助理已改名",()=>renameAssistant(bot));renameAssistant(nickname)}name(undefined)}}/></Row>
 <Field label="身份设定" id="identity" hint="只影响交流方式，不扩大权限。"/><Row label="性格与场景"><button onClick={()=>openSettings("reply")}>调整并预览</button></Row></>
 case "reply":return <Replies/>
 case "alerts":return <>
 <Row label="主动程度" hint="仅改变日常提示，安全告警始终保留。" reset="initiative"><Steps label="主动程度" labels={["被动","低","适中","积极"]} value={v.initiative} set={initiative=>setPersonal({initiative})}/></Row>
 <Field id="boundary" label="工作日分界" hint="只影响简报和工作统计。"/>
 <Toggle id="brief" label="每日简报" hint="收件箱在指定时间后显示本工作日简报。"/>
 {v.brief&&<Field id="briefTime" label="简报时间"/>}
 <Toggle id="mute" label="暂停普通提醒" hint="在勿扰时段内暂缓普通提醒，收件箱仍保留记录。"/>
 {v.mute&&<><Field id="quietStart" label="勿扰开始"/><Field id="quietEnd" label="勿扰结束" hint="开始和结束相同时关闭定时勿扰。"/></>}
 <button onClick={showInbox}>打开收件箱</button></>
 case "general":return <><WindowOptions/>
 <Field id="guide" label="操作引导" options={["完整引导","智能引导","精简引导"]} hint="精简引导仅保留必要提示和风险提醒。"/>
 <Row label="重新开始引导"><button onClick={()=>{closeSettings();useAgent.setState({welcome:true,accountOpen:true})}}>打开欢迎页</button></Row>
 <Transfer/>
 <Row label="用一句话调整" hint={err||"例如「回答简短一点」「把字号改为 16」「关闭时间轴」。也可以直接在聊天框输入。"}><input aria-label="偏好指令" value={input} onChange={e=>edit(e.target.value)}/><button onClick={()=>{if(natural(input.replaceAll(" ",""))){edit("");warn("")}else warn("未识别为普通偏好，请使用对应设置。")}}>应用</button></Row></>
 case "appearance":return <><div className="between"><b>工作台主题</b><small>悬停预览，点击保存。</small></div><ThemeGallery/><Field id="font" label="界面字体" options={["Microsoft YaHei UI","Microsoft YaHei","DengXian","SimSun"]}/>
 {(["size","zoom"] as const).map(id=><Row key={id} label={id==="size"?"对话字号":"界面缩放"} reset={id}><input type="range" aria-label={id==="size"?"对话字号":"界面缩放"} min={id==="size"?12:80} max={id==="size"?22:130} step={id==="size"?1:5} value={v[id]} onChange={e=>setPersonal({[id]:+e.target.value})}/>{v[id]}{id==="size"?" px":"%"}</Row>)}
 <Row label="界面密度" hint="调整侧栏和对话区间距。" reset="compact"><Segment labels={["舒适","紧凑"]} value={Number(v.compact)} set={n=>setPersonal({compact:!!n})}/></Row><Toggle id="motion" label="动画效果" hint="关闭界面过渡与旋转动画。"/></>
 case "keys":return <Shortcuts/>
 case "usage":return <ActivityView/>
 case "storage":return <Storage/>
 case "skills":return <><p>仅列出当前环境发现的技能。启用需进入项目授权。</p>{cat?.warning&&<p>{cat.warning}</p>}
 {cat?.skills.map(s=><Row key={s.id} label={s.name} hint={s.description}>{s.disabled?"不可用":cat.enabled.skills.includes(s.id)?"已启用":"未启用"}</Row>)}
 {!cat?.skills.length&&<p>暂无可用技能。</p>}<button disabled={!project} onClick={()=>openTool("extensions")}>管理技能和 MCP</button></>
 case "about":return <><h2>AmbAI　{host?.buildLabel||host?.version}</h2><p>本机数据　{host?.data}</p>
 <button onClick={()=>perform(async()=>{await invoke("help",{})})}>打开离线使用手册</button> <input aria-label="搜索帮助" placeholder="搜索离线帮助" value={input} onChange={e=>edit(e.target.value)}/>
 {([["模型登录","使用内网账号或自定义 API。未登录可使用本地工程。","account"],["编译和调试","先配置 Keil 工具路径，再用 Keil 工具条编译、烧录与调试。","paths"],["快捷键","录制新的组合键或恢复默认值。","keys"],["存储管理","先查看空间占用和过期索引明细，然后确认清理。","storage"]] as const).filter(a=>a.join("").includes(input)).map(([name,hint,id])=><Row key={id} label={name} hint={hint}><button onClick={()=>openSettings(id)}>前往设置</button><button onClick={()=>{closeSettings();newChat();change({text:"请介绍 AmbAI 的"+name+"。"})}}>问 A宝</button></Row>)}<details><summary>Lucide 图标许可</summary><pre style={{whiteSpace:"pre-wrap"}}>{lucideLicense}</pre></details></>
 case "labs":return <p>当前版本没有可选的实验功能。测试版渠道在「软件更新」中选择。</p>
 }
 const links:Partial<Record<SettingsPage,string[][]>>={device:[["设备连接与调试计划","device"]],security:[["项目权限规则（.ambai/permissions.json）","rules"],["工程资料授权","permissions"]],memory:[["工程专属规则","rules"],["项目知识","knowledge"]],svn:[["本地版本与服务器 SVN","versions"]],feishu:[["飞书需求与地址协议","materials"]],share:[["测试报告与记录","reports"],["本地发布","delivery"]]}
 return <>
 {page==="security"&&<><PermissionModeControl/><Toggle id="plan" label="默认计划模式" hint="新任务先评审方案，关闭后按权限执行。"/><Row label="权限范围" hint="资料读取与工程写入由当前项目和任务授权决定。切换账号或回复风格不会扩大权限。"><button onClick={()=>openSettings("account")}>账号与模型</button></Row></>}
 {page==="device"&&<Row label="Keil 调试连接" hint="使用 Keil UVSOCK（端口 4823）调试；状态与连接提示见 Keil 操作工具条。"><button onClick={()=>openSettings("paths")}>检查工具路径</button></Row>}
 {page==="svn"&&<Row label="SVN 客户端" hint="客户端路径保存在本机，服务器目录跟随项目。"><button onClick={()=>openSettings("paths")}>设置路径</button></Row>}
 {page==="memory"&&<p>项目资料和规则按工程隔离。个人表达偏好在「对话与回复」中调整。</p>}
 {page==="feishu"&&<p>飞书用于研发与应用之间的需求和协议协作。源码和原理图保留在本地。</p>}
 {page==="share"&&<p>从当前项目选择要整理的记录与交付物。打开页面不会自动发送文件。</p>}{links[page]?.map(([label,id])=><Row key={id} label={label} hint={project?project.title:"选择项目后，在对应工程里管理。"}><button onClick={()=>openTool(id)}>{project?"打开项目设置":"选择项目"}</button></Row>)}</>
}
