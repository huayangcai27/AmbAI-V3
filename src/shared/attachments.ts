export type Attachment = {
  id: string
  name: string
  kind: "image" | "text"
  size: number
  preview: string
  warning?: string
}

export type AttachmentInput = { name: string; data: Uint8Array }

export const attachmentLimits = {
  count: 12,
  bytes: 20 * 1024 * 1024,
  total: 40 * 1024 * 1024,
  text: 120_000,
  preview: 1500
} as const

export const attachmentImages = [".png", ".jpg", ".jpeg", ".webp"]
export const attachmentDocuments = [".pdf", ".docx", ".xlsx"]
