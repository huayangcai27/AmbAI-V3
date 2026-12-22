const el = id => document.getElementById(id)
let auth = "", tickets = [], active
async function request(url,method="GET",body){
  const res=await fetch(url,{method,headers:{Authorization:"Bearer "+auth,"Content-Type":"application/json"},
    body:body && JSON.stringify(body),redirect:"error"})
  if(res.status===503||res.status===409)throw Error((await res.json()).detail||"请刷新后重试")
  if(!res.ok)throw Error(res.status===403?"请核对管理凭据":"操作未完成，请核对参数和服务")
  return res.json()
}
function listen(id,event,action){
  el(id).addEventListener(event,async e=>{
    e.preventDefault()
    el("message").textContent=""
    try{await action(e)}catch(err){el("message").textContent=err.message}
  })
}
function render(){
  const list=el("list")
  list.replaceChildren()
  for(const t of tickets){
    const caption=[t.kind,t.status,t.module,t.title].join(" · ")
    if(!caption.includes(el("filter").value))continue
    const button=document.createElement("button")
    button.textContent=caption
    button.setAttribute("aria-current",String(active?.id===t.id))
    button.onclick=()=>{select(t);render()}
    list.append(button)
  }
  if(!list.childElementCount)list.textContent="暂无匹配事项"
}
function select(t){
  active=t
  el("title").textContent=t.title
  el("info").textContent=[t.kind,t.module,t.version,t.created+" UTC"].join(" · ")
  el("body").textContent=t.body
  const files=el("attachments")
  files.replaceChildren()
  if(t.attached){
    const btn=document.createElement("button")
    btn.textContent="查看随附诊断和截图"
    files.append(btn)
    btn.onclick=async()=>{
      btn.disabled=true
      try{
        const data=await request("/admin/"+t.id+"/attachments")
        if(active!==t)return
        files.replaceChildren()
        if(data.diagnostics){
          const pre=document.createElement("pre")
          pre.textContent=data.diagnostics
          files.append(pre)
        }
        if(data.screenshot?.startsWith("data:image/png;base64,")){
          const img=new Image()
          img.alt="用户附带截图"
          img.src=data.screenshot
          files.append(img)
        }
      }catch(e){if(active===t){btn.disabled=false;el("message").textContent=e.message}}
    }
  }
  const meta=t.submission
  el("knowledge").hidden=!meta
  el("knowledge").textContent=meta?[
    meta.category,"署名（自填） "+meta.author,"适用范围 "+meta.scope,"验证说明 "+meta.verification,
    "相同正文另有 "+t.duplicates+" 项",t.svn?"已共享 r"+t.svn:t.writable?"受理后可确认共享":"公共库写入已关闭"
  ].join(" · "):""
  el("share").hidden=!(meta&&t.writable&&!t.svn&&["已受理","待回读"].includes(t.status))
  el("share").textContent=t.publishing?"重试共享并回读":"确认共享到公共库"
  el("review").hidden=!!t.publishing
  el("review").elements.reply.value=t.reply
  el("review").elements.status.value=t.status
  const history=el("reviews")
  history.textContent="读取中…"
  request("/admin/"+t.id+"/reviews").then(rows=>{
    if(active!==t)return
    history.replaceChildren(...rows.map(row=>{
      const p=document.createElement("p")
      p.textContent=[row.updated+" UTC",row.status,row.reply].join(" · ")
      return p
    }))
    if(!rows.length)history.textContent="还没有处理记录"
  }).catch(e=>{if(active===t)history.textContent=e.message})
}
async function load(){
  const data=await request("/admin")
  tickets=data.tickets
  el("identity").textContent={admin:"超级管理员",maintenance:"维护人员",reviewer:"资源审核人员"}[data.role]
  el("channels").hidden=data.role==="reviewer"
  el("desk").classList.toggle("reviewer",data.role==="reviewer")
  el("desk").hidden=el("leave").hidden=false
  el("login").hidden=true
  el("message").textContent="待处理 "+tickets.filter(t=>t.status==="待处理").length+" 项"
  el("history").replaceChildren(...data.history.map(r=>{
    const p=document.createElement("p")
    p.textContent=[r.channel,r.version,r.enabled?"启用":"暂停",r.created+" UTC",r.notes].join(" · ")
    return p
  }))
  if(tickets.length)select(tickets.find(t=>t.id===active?.id)||tickets[0])
  render()
}
listen("login","submit",async()=>{auth=el("key").value;el("key").value="";await load()})
listen("leave","click",()=>location.reload())
listen("filter","input",render)
listen("refresh","click",load)
listen("review","submit",async e=>{
  await request("/admin/"+active.id,"PATCH",{...Object.fromEntries(new FormData(e.target)),revision:active.revision})
  await load()
})
listen("share","click",async()=>{
  const t=active
  if(!confirm("将《"+t.title+"》的正文、署名、分类、适用范围和验证说明写入公共 SVN。确认已核对内容，可以共享？"))return
  el("share").disabled=true
  try{await request("/admin/"+t.id+"/share","POST",{revision:t.revision})}
  finally{el("share").disabled=false;await load()}
})
listen("publish","submit",async e=>{
  const data=Object.fromEntries(new FormData(e.target))
  data.enabled=!!data.enabled
  if(!confirm((data.enabled?"启用 ":"暂停 ")+data.channel+" · "+data.version+"？"))return
  await request("/admin/release","POST",data)
  e.target.reset()
  await load()
})