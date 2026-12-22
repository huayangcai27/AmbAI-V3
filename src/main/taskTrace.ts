import type { Project } from "../shared/types"
import type { TaskTrace } from "../shared/agent"
import type { Store } from "./store"
import { buildLinksKey } from "./agentArtifacts"
import { listMaterials,verifyMaterial } from "./materials"

type Doc={id:string;label:string;digest:string}
const key=(store:Store,p:Project,id:string)=>buildLinksKey(store,p)+"/trace/"+id
const label=(m:{kind:string;title:string;revision:string})=>[m.kind,m.title,m.revision].join(" · ")

export function traceTask(store:Store,p:Project,{task,material,link}:{task:string;material?:string;link?:boolean}):TaskTrace {
  const k=key(store,p,task)
  const docs=store.get<Doc[]>(k,[])
  const current=listMaterials(p)
  if(material){
    if(link===undefined)throw Error("请选择关联或移除")
    const i=docs.findIndex(d=>d.id===material)
    if(link&&i<0){
      const {row}=verifyMaterial(p,material)
      docs.push({id:row.id,label:label(row),digest:row.digest})
    }
    if(!link&&i>=0)docs.splice(i,1)
    store.set(k,docs)
  }
  const materials:TaskTrace["materials"]=docs.map(doc=>{
    let issue=""
    try{if(verifyMaterial(p,doc.id).row.digest!==doc.digest)issue="快照已变化"}
    catch{issue="快照不可核对"}
    return {id:doc.id,label:doc.label,linked:true,issue}
  })
  for(const m of current)if(!docs.some(d=>d.id===m.id))materials.push({id:m.id,label:label(m),linked:false})
  return {materials,releases:store.get(k+"/releases",[])}
}

// 仅冻结本次交付确实采用的构建。仅靠版本名或同一工程不能建立任务关联。
export function freezeDelivery(store:Store,p:Project,revision:number,delivery:{
  stem:string;inputs:{id:string;replay?:string}[];outputs:{file:string;hash:string}[];source:string
}){
  const batches=delivery.inputs.map(i=>i.id)
  for(const t of p.targets){
    const q={...p,active:t.id}
    const links=store.get<{task:string;batch:string;uid:string;copyId?:string}[]>(buildLinksKey(store,q),[])
    for(const id of new Set(links.filter(l=>l.uid===p.uid&&!l.copyId&&batches.includes(l.batch)).map(l=>l.task))){
      const k=key(store,q,id), rows=store.get<TaskTrace["releases"]>(k+"/releases",[])
      if(rows.some(r=>r.revision===revision))continue
      const linked=traceTask(store,q,{task:id}).materials.filter(m=>m.linked)
      const snapshot={revision,time:new Date().toISOString(),stem:delivery.stem,batches,
        source:delivery.source,inputs:delivery.inputs,outputs:delivery.outputs,
        references:store.get<Doc[]>(k,[]),documents:linked.map(m=>m.label+(m.issue?" · "+m.issue:"")),
        files:delivery.outputs.map(o=>o.file),replays:delivery.inputs.flatMap(i=>i.replay?[i.replay]:[])}
      store.set(k+"/releases",[snapshot,...rows])
    }
  }
}
