export interface MaterialInput {
  kind: "需求" | "协议" | "反馈"
  author?:string
  deadline?:string
  summary?:string
  title: string
  revision: string
  sheet: string
  origin: string
}
export type Material = MaterialInput & { id: string; file: string; digest: string; time: string; bytes: number }
export type MaterialRequest = {action:"list"} | {action:"upload"; input:MaterialInput} | {action:"verify"|"preview";id:string} | {action:"compare";id:string;prior:string}
export type MaterialPreview = {body:string;warning?:string;title:string}
export type MaterialChanges = {title:string;from:string;to:string;warnings:string[];changes:{added:boolean;text:string}[]}
