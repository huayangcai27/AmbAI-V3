import { describe, it, expect } from "vitest"
import { KeilSelection,editRequest } from "../src/main/defuBridge"
import { readImageInputs } from "../src/shared/imageInput"

describe("qa-49 编辑、选窗和图片能力",()=>{
  it("草稿编辑只接受附件编号，不接受传入路径或图片",()=>{
    const request={attachmentId:"4547db4c-5657-4048-a668-6b445d808387",slots:1,bytes:250000}
    expect(editRequest.parse(request)).toEqual(request)
    expect(editRequest.safeParse({...request,png:Buffer.alloc(0)}).success).toBe(false)
    expect(editRequest.safeParse({...request,attachmentId:"C:/sample.png"}).success).toBe(false)
  })
  const rows = [{id:"window:480:0",name:"UV4.exe"},{id:"window:490:0",name:"用户工程"}]
  it("按原生进程筛选，排除冒用标题，正确识别无 Keil 关键字窗口",async()=>{
    const selection=new KeilSelection(async()=>new Map([["490",{pid:49,started:"123"}]]))
    const list=await selection.list(rows,"UV4.exe")
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({name:"用户工程",pid:49,process:"UV4.exe"})
    const frame=async(id:string,pid:number)=>[id,pid]
    await expect(selection.take("window:490:0","用户工程",()=>"UV4.exe",frame)).rejects.toThrow("失效")
    await expect(selection.take(list[0].id,list[0].name,()=>"UV4.exe",frame)).resolves.toEqual(["window:490:0",49])
    await expect(selection.take(list[0].id,list[0].name,()=>"UV4.exe",frame)).rejects.toThrow("失效")
    const [next]=await selection.list(rows,"UV4.exe")
    await expect(selection.take(next.id,next.name,()=>"另一个安装目录/UV4.exe",frame)).rejects.toThrow("已变化")
  })
  it("取帧过程中重启，即便同句柄、同 PID 也拒绝",async()=>{
    let started="12345"
    const selection=new KeilSelection(async()=>new Map([["490",{pid:49,started}]]))
    const [ticket]=await selection.list(rows,"UV4.exe")
    await expect(selection.take(ticket.id,ticket.name,()=>"UV4.exe",async()=>{started="12346";return "pixels"})).rejects.toThrow("已变化")
  })
  it("仅采信所属模型明确的输入能力，未知值保留未知，冲突时禁止传图",()=>{
    expect(readImageInputs([{id:"gpt",output_modalities:["image"]},{id:"x",input_modalities:["text"]}],["gpt"])).toBeUndefined()
    expect(readImageInputs([
      {id:"a",input_modalities:["text","image"]},{id:"b",architecture:{input_modalities:["text"]}},
      {id:"c",capabilities:{vision:true}},{id:"c",supports_image_input:false},
      {id:"d",input_modalities:["unknown"]},{id:"e",capabilities:{vision:"true"}}
    ],["a","b","c","d","e"])).toEqual({a:true,b:false,c:false})
  })
})
