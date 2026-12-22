import fs from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import {
  attachmentDocuments,
  attachmentImages,
  attachmentLimits as limits,
  type Attachment,
  type AttachmentInput
} from "../shared/attachments"
import { decodeBytes, safe, sha } from "./files"
import { execute, needed } from "./tools"
import { repeatSheetHeaders } from "./sheetContext"

const nameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine((name) => !/[\/\\:"<>|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) && !/[. ]$/.test(name))
const contentSchema = z.object({
  sheets:z.array(z.string().max(255)).max(256).optional(),
  text: z.string().max(limits.text * 2),
  warning: z.string().max(2048).optional(),
  thumbnail: z
    .string()
    .max(512 * 1024)
    .regex(/^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/)
    .optional()
})
const recordSchema = contentSchema.extend({
  id: z.uuid(),
  name: nameSchema,
  size: z.number().int().positive().max(limits.bytes),
  digest: z.string().regex(/^[a-f0-9]{64}$/)
})
type Content = z.infer<typeof contentSchema>
type Saved = z.infer<typeof recordSchema>

// 任务重启后实际使用缓存中的正文，校验时须同时覆盖原件和提取结果。
function digest(data: Buffer, record: Omit<Saved, "digest">) {
  const { id, name, text, warning, thumbnail } = record
  return sha(JSON.stringify([sha(data), id, name, text, warning, thumbnail]))
}

function describe({ id, name, size, warning, thumbnail, text }: Saved): Attachment {
  return {
    id,
    name,
    size,
    warning,
    kind: thumbnail ? "image" : "text",
    preview: thumbnail ?? clip(text, limits.preview)
  }
}

function clip(text: string, max: number) {
  // 不在代理对中间截断，避免复制预览时损坏最后一个字符。
  if (text.length <= max) return text
  const end = /[\ud800-\udbff]/.test(text[max - 1]) ? max - 1 : max
  return text.slice(0, end)
}

function plain(data: Buffer): Content {
  let text: string
  try {
    const bom = data.length >= 2 ? data.readUInt16LE(0) : 0
    text =
      bom === 0xfeff || bom === 0xfffe
        ? new TextDecoder(bom === 0xfeff ? "utf-16le" : "utf-16be", { fatal: true }).decode(data)
        : decodeBytes(data).text
  } catch {
    throw Error("请使用 UTF-8、GBK 或带 BOM 的 UTF-16 文本")
  }
  if (/[\x00-\x08\x0e-\x1a\x1c-\x1f]/.test(text)) throw Error("文件含二进制数据，无法作为文本读取")
  if (!text.trim()) throw Error("未读到文字")
  if (text.length <= limits.text) return { text }
  const part = clip(text, limits.text)
  return { text: part, warning: "文本较长，仅提取了开头 " + part.length + " 个字符" }
}

async function bytes(file: string, max: number) {
  const info = await fs.lstat(file)
  if (!info.isFile() || info.isSymbolicLink() || !info.size || info.size > max)
    throw Error("请使用非空、非链接且不超过 20 MiB 的常规文件")
  const data = await fs.readFile(file)
  if (data.length !== info.size) throw Error("附件大小已变化，请重新选择")
  return data
}

export class Attachments {
  constructor(
    private dir: string,
    public python: string,
    private serviceRoot: string
  ) {}

  private async folder() {
    await fs.mkdir(this.dir, { recursive: true })
    const folder = safe(await fs.realpath(this.dir), "attachments")
    await fs.mkdir(folder, { recursive: true })
    if ((await fs.lstat(folder)).isSymbolicLink()) throw Error("附件目录不能是链接")
    return folder
  }

  async parse(name: string, data: Buffer, sheet = ""): Promise<Content> {
    const ext = path.extname(name).toLowerCase()
    const image = attachmentImages.includes(ext)
    if (!image && !attachmentDocuments.includes(ext)) return plain(data)
    // 传递已核对的字节，解析器无需访问工程或根据附件内容打开外部文件。
    const result = await execute(
      needed(this.python, "Python 3.12+"),
      ["-I", "-B", "-X", "utf8", path.join(this.serviceRoot, "attachments.py"), ext, String(limits.text), ...(sheet && ext === ".xlsx" ? [sheet] : [])],
      this.serviceRoot,
      { input: data.toString("base64"), timeout: 25_000, limit: 2 * 1024 * 1024 }
    )
    if (result.code) throw Error("文档解析服务异常退出，请检查 Python 环境")
    const reply = JSON.parse(result.text)
    if (typeof reply.error === "string") throw Error(reply.error)
    const content = contentSchema.parse(reply)
    if (image !== !!content.thumbnail) throw Error("附件内容和文件类型不符")
    return content
  }

  // 只供主进程在核对工程及授权范围后调用。深度分析不会创建聊天附件。
  async extract(file: string): Promise<{ text: string; warning?: string }> {
    if (!path.isAbsolute(file)) throw Error("请指定工程中的完整文件路径")
    const { text, warning } = await this.parse(path.basename(file), await bytes(file, limits.bytes))
    if (attachmentImages.includes(path.extname(file).toLowerCase()))
      return { text: "", warning: "图片未进行文字识别" }
    return { text, warning }
  }

  async add(files: AttachmentInput[]): Promise<Attachment[]> {
    if (!Array.isArray(files) || !files.length || files.length > limits.count)
      throw Error("每批请选择 1 至 12 个附件")
    let total = 0
    for (const file of files) {
      if (!nameSchema.safeParse(file?.name).success) throw Error("附件名称无效")
      if (!(file.data instanceof Uint8Array) || !file.data.byteLength || file.data.byteLength > limits.bytes)
        throw Error(file.name + " 需为非空文件，最大 20 MiB")
      total += file.data.byteLength
    }
    if (total > limits.total) throw Error("每批附件合计不能超过 40 MiB")
    const staged: { record: Saved; data: Buffer }[] = []
    for (const file of files) {
      const data = Buffer.from(file.data)
      try {
        const details = {
          id: randomUUID(),
          name: file.name,
          size: data.length,
          ...(await this.parse(file.name, data))
        }
        if (/\.xlsx$/i.test(file.name)) details.text=repeatSheetHeaders(details.text,limits.text)
        staged.push({ record: { ...details, digest: digest(data, details) }, data })
      } catch (error) {
        throw Error(file.name + "：" + (error instanceof Error ? error.message : "读取失败"))
      }
    }

    const folder = await this.folder()
    const created: string[] = []
    try {
      for (const { record, data } of staged) {
        const base = safe(folder, record.id)
        // 文件系统中只用随机 ID 与已知图像后缀。原名只作显示，不能决定保存路径。
        const ext = record.thumbnail ? path.extname(record.name).toLowerCase() : ".bin"
        for (const [dest, value] of [
          [base + ext, data],
          [base + ".json", JSON.stringify(record)]
        ] as const) {
          const handle = await fs.open(dest, "wx")
          created.push(dest)
          try {
            await handle.writeFile(value)
          } finally {
            await handle.close()
          }
        }
      }
      return staged.map(({ record }) => describe(record))
    } catch (error) {
      await Promise.allSettled(created.map((file) => fs.unlink(file)))
      throw error
    }
  }

  async read(id: string, includePng = false): Promise<{ attachment: Attachment; text: string; image?: string; png?: Buffer }> {
    if (!z.uuid().safeParse(id).success) throw Error("附件编号无效")
    const folder = await this.folder()
    const meta = await bytes(safe(folder, id + ".json"), 2 * 1024 * 1024)
    let record: Saved
    try {
      record = recordSchema.parse(JSON.parse(meta.toString("utf8")))
    } catch {
      throw Error("附件信息损坏，请重新添加")
    }
    if (record.id !== id) throw Error("附件编号不匹配，请重新添加")
    const ext = path.extname(record.name).toLowerCase()
    if (!!record.thumbnail !== attachmentImages.includes(ext)) throw Error("附件类型已变化，请重新添加")
    const file = safe(folder, id + (record.thumbnail ? ext : ".bin"))
    const data = await bytes(file, limits.bytes)
    if (data.length !== record.size || digest(data, record) !== record.digest)
      throw Error("附件已变化，请重新添加")
    return { attachment: describe(record), text: record.text, image: record.thumbnail ? file : undefined,
      ...(includePng && ext === ".png" && record.thumbnail ? {png:data} : {}) }
  }
}
