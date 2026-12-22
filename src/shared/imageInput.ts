// 仅信任当前服务明确声明的输入格式。缺失时保留用户主动发送的选择，不按模型名称猜测。
export function readImageInputs(rows: unknown[], ids: string[]): Record<string,boolean> | undefined {
  const allowed = new Set(ids)
  const result = new Map<string,boolean>()
  for (const row of rows) {
    if (!row || typeof row !== "object") continue
    const m = row as Record<string,unknown>
    if (typeof m.id !== "string" || !allowed.has(m.id)) continue
    const fields = (value:unknown):Record<string,unknown> =>
      value && typeof value === "object" ? value as Record<string,unknown> : {}
    const capabilities = fields(m.capabilities)
    const declarations = [m.supports_image_input, capabilities.vision, capabilities.image_input]
      .filter((v):v is boolean => typeof v === "boolean")
    for (const list of [m.input_modalities, fields(m.architecture).input_modalities, capabilities.input_modalities]) {
      if (!Array.isArray(list) || !list.length || !list.every(x=>typeof x==="string")) continue
      if (list.some(x=>/^(?:input_)?image$/i.test(x))) declarations.push(true)
      else if (list.every(x=>/^(?:input_)?(?:text|audio|video|file)$/i.test(x))) declarations.push(false)
    }
    // 存在明确的否定声明时不将用户图片传给模型。
    if (declarations.length) result.set(m.id, result.get(m.id)!==false && declarations.every(Boolean))
  }
  return result.size ? Object.fromEntries(result) : undefined
}
