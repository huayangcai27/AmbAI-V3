export type SharedResources = {
  packs: { vendor: string; family: string; version: string; descriptor: string }[]
  incomplete: boolean
  templates: string[]
  assets: { name: string; description: string }[]
  freeRTOS: boolean
}

export type Library = { warning?:string; revision:number; files:{id:string;name:string;bytes:number;revision:number;local:boolean}[] }
export type SharedResourceRequest = {
  library: [{action:"list"|"sync"}|{action:"fetch"|"export";id:string},Library]
  sharedResources: [{}, SharedResources]
}
