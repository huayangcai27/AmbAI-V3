export type Resource = {key:string; mode:"read"|"write"}
export interface Operation {
  taskId:string; runId:string; operationId:string; tool:string; resources:Resource[]
  phase:string; hardware:boolean; erase:boolean; scope:string; reason:string; owner?:string
  createdAt:number; updatedAt:number; history:{phase:string;at:number}[]
  meta?:{files?:string[];args?:unknown}; result?:{evidence?:string;summary?:string;stamp?:string;board?:string}
}
export interface CoreTask {
  taskId:string; runId:string; project:string; target:string; goal:string; status:string; reason:string
  createdAt:number; updatedAt:number; state?:unknown; snapshot?:Snapshot; operations:Operation[]
  grants:{scope:string;at:number;revokedAt?:number;reason?:string;erase:boolean}[]
  runs:{runId:string;goal:string;at:number}[]
}
export type Snapshot={stamp:string;files:Record<string,string>;build:string;product:string;target:string;epoch:number}
export type CoreDetail={task:CoreTask;changed:string[];stamp:string;stale:string[];tools:string[];canResume:boolean}
export type CoreStatus={online:boolean;message:string;tasks:CoreTask[];owners:string[]}
export type EvidencePage={text:string;offset:number;total:number;image?:string}

