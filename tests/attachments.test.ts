import fs from "node:fs"
import path from "node:path"
import iconv from "iconv-lite"
import { beforeAll, expect, it } from "vitest"
import { Attachments } from "../src/main/attachments"
import { attachmentLimits } from "../src/shared/attachments"
import { ensure } from "../src/main/files"
import { detect, execute } from "../src/main/tools"

const root = fs.mkdtempSync(path.join(ensure(path.resolve("out/test/attachments")), "case-"))
const python = detect().python
const storage = path.join(root, "storage")
const create = () => new Attachments(storage, python, path.resolve("services"))
const input = (name: string) => ({ name, data: fs.readFileSync(path.join(root, name)) })

beforeAll(async () => {
  ensure(path.join(storage, "attachments"))
  const result = await execute(
    python,
    ["-I", "-B", "-X", "utf8", path.resolve("tests/attachments-fixture.py")],
    root
  )
  expect(result.code, result.err).toBe(0)
}, 20_000)

it("preserves Chinese plain text, caps previews and distinguishes long extracts", async () => {
  const files = await create().add([
    { name: "main.c", data: iconv.encode("// 温度\r\n", "cp936") },
    { name: "波形.csv", data: Buffer.from("\ufeff编号,时间\n1,1000", "utf16le") },
    { name: "uart.log", data: Buffer.from("x".repeat(1499) + "🙂" + "延迟".repeat(65_000)) }
  ])
  expect(files[0].preview).toBe("// 温度\r\n")
  expect(files[1].preview).toBe("编号,时间\n1,1000")
  expect(files[2].preview).toHaveLength(1499)
  expect(files[2].warning).toContain("仅提取")
  const saved = await create().read(files[2].id)
  expect(saved.text).toHaveLength(attachmentLimits.text)
  expect(saved.image).toBeUndefined()
  expect(saved.attachment).toEqual(files[2])
  const record = path.join(storage, "attachments", files[0].id + ".json")
  const old = JSON.parse(fs.readFileSync(record, "utf8"))
  fs.writeFileSync(record, JSON.stringify({ ...old, text: "unexpected" }))
  await expect(create().read(files[0].id)).rejects.toThrow("附件已变化")
})

it("tags Word paragraphs/tables and visible Excel cells by actual sheet, row and column", async () => {
  const [doc, xls] = await create().add([input("规约.docx"), input("电流.xlsx")])
  expect(doc.preview).toBe("[段落 1] 地址表\n[表格 1 第 1 行] 寄存器 | 0x1000\n[段落 2] 尾注")
  expect(doc.warning).toContain("图片")
  const sheet = await create().read(xls.id)
  expect(sheet.text).toBe(
    "[工作表 测量 第 9 行] A9 测量值 | C9 12.3\n[工作表 参数 第 3 行] C3 量程 | D3 =1+2（缓存值 3）"
  )
  expect(xls.warning).toContain("未重新计算")
  expect(xls.warning).toContain("隐藏")
}, 20_000)

it("长表分段携带多级合并表头，保留倍率及原始坐标，不污染原始文件比较", async () => {
  const service=create(),file=input("长表.xlsx")
  const [ref]=await service.add([file])
  const {text}=await service.read(ref.id)
  const blocks=text.split("[分段表头参考]\n")
  expect(blocks).toHaveLength(3)
  for(const block of blocks){
    expect(block).toContain("A2 寄存器地址（合并 A2:A3）")
    expect(block).toContain("B2 数据格式（合并 B2:C2）")
    expect(block).toContain("B3 倍率 | C3 单位")
  }
  expect(blocks[2]).toContain("[工作表 协议 第 110 行] A110 30110 | B110 0.01 | C110 mA ↵ 交流")
  expect((await service.parse(file.name,file.data)).text).not.toContain("[分段表头参考]")
},20_000)

it("keeps PDF page references across a blank page and reports incomplete extraction", async () => {
  const before = fs.readdirSync(path.join(storage, "attachments"))
  const content = await create().extract(path.join(root, "manual.pdf"))
  expect(content.text).toMatch(/^\[第 1 页\]\nUART +baud\n *COM1 +9600\n\[第 3 页\]\nCRC$/)
  expect(content.warning).toContain("第 2 页")
  expect(fs.readdirSync(path.join(storage, "attachments"))).toEqual(before)
}, 20_000)

it("returns a thumbnail and verifies the original before handing an image to a task", async () => {
  const [item] = await create().add([input("截图.png")])
  expect(item.kind).toBe("image")
  expect(item.preview).toMatch(/^data:image\/png;base64,/)
  const { image } = await create().read(item.id)
  expect(image).toBe(path.join(storage, "attachments", item.id + ".png"))
  expect(fs.readFileSync(image!)).toEqual(input("截图.png").data)
  fs.appendFileSync(image!, "tampered")
  await expect(create().read(item.id)).rejects.toThrow("附件已变化")
}, 20_000)

it("refuses malformed content, traversal and inflation without a partial batch", async () => {
  const service = create()
  const before = fs.readdirSync(path.join(storage, "attachments"))
  await expect(service.read("../manual.pdf")).rejects.toThrow("编号")
  const large = new Uint8Array(attachmentLimits.bytes)
  await expect(service.add(Array(13).fill({ name: "a", data: large }))).rejects.toThrow("12")
  await expect(service.add(Array(3).fill({ name: "a", data: large }))).rejects.toThrow("40")
  await expect(
    service.add([{ name: "a", data: new Uint8Array(attachmentLimits.bytes + 1) }])
  ).rejects.toThrow("20")
  await expect(service.add([{ name: "..\\out.log", data: Buffer.from("ok") }])).rejects.toThrow("名称")
  await expect(service.add([{ name: "file.txt", data: Buffer.from("a\0b") }])).rejects.toThrow("文本")
  await expect(service.add([{ name: "data.png", data: Buffer.from("bad") }])).rejects.toThrow("无法解析")
  await expect(service.add([input("规约.docx"), input("dtd.docx")])).rejects.toThrow("XML")
  await expect(service.add([input("traversal.xlsx")])).rejects.toThrow("路径")
  await expect(service.add([input("size.docx")])).rejects.toThrow("压缩比例")
  expect(fs.readdirSync(path.join(storage, "attachments"))).toEqual(before)
}, 20_000)
