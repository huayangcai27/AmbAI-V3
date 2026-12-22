import { describe,expect,it } from "vitest"
import { captureRequest,decodeCapture,windowRequest } from "../src/main/defuBridge"
import { attachmentLimits } from "../src/shared/attachments"

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64")
const budget = {slots:2,bytes:png.length*2}
const u32 = (value:number) => {
  const b=Buffer.alloc(4)
  b.writeUInt32LE(value)
  return b
}
const data = Buffer.concat([u32(2),u32(png.length),png,u32(png.length),png])
describe("DefuSnap 单次截图协议",()=>{
  it("按原始顺序传输图片，单张不加序号",()=>{
    const two = decodeCapture(data,"截图",budget)
    expect(two.map(f=>f.name)).toEqual(["截图-01.png","截图-02.png"])
    expect(two.every(f=>png.equals(f.data))).toBe(true)
    expect(decodeCapture(Buffer.concat([u32(1),u32(png.length),png]),"图",budget)[0].name).toBe("图.png")
  })
  it("损坏、截断、超过剩余附件容量时整批不添加",()=>{
    const huge = Buffer.from(data)
    huge.writeUInt32BE(16385,8+16)
    for(const b of [data.subarray(0,-1),data.subarray(0,6),Buffer.alloc(4),Buffer.concat([data,u32(0)]),huge])
      expect(()=>decodeCapture(b,"图",budget)).toThrow()
    expect(()=>decodeCapture(data,"图",{...budget,slots:1})).toThrow()
    expect(()=>decodeCapture(data,"图",{...budget,bytes:budget.bytes-1})).toThrow()
  })
  it("禁止向截图命令传入文件路径、任意程序或越界额度",()=>{
    expect(captureRequest.parse(budget)).toEqual(budget)
    for(const item of [{slots:0},{bytes:attachmentLimits.total+1},{path:"out"},{exe:"cmd.exe"}])
      expect(captureRequest.safeParse({...budget,...item}).success).toBe(false)
    expect(windowRequest.safeParse({...budget,id:"window:1:0",title:"UV4.exe"}).success).toBe(true)
    expect(windowRequest.safeParse({...budget,id:"window:1:0"}).success).toBe(false)
  })
})
