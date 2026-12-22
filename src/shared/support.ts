export const kinds=["软件问题","功能建议","兼容性问题","异常报告","公共资源审核"] as const
export const categories=["开发规范","硬件应用经验","固件开发经验","通信经验","功能解决方案","故障案例","验证经验"] as const
export type Submission={category:typeof categories[number];author:string;scope:string;verification:string}
export type Feedback={submission?:Submission;kind:typeof kinds[number];module:string;title:string;body:string;version:string;diagnostics?:string;screenshot?:string}
export type Channel="stable"|"beta"
export type SupportCommand=
  |{action:"list"|"diagnostics"}
  |{action:"submit";ticket:Feedback}
  |{action:"refresh"|"remove";id:string}
  |{action:"check";channel:Channel}
  |{action:"download";channel:Channel;seq:number;digest:string}
export type SupportView={
  diagnostics?:string
  origin:string
  tickets:(Feedback & {id:string;status:string;reply:string;pending:boolean})[]
  update?:{seq:number;channel:Channel;version:string;notes:string;digest:string}|null
  folder?:string
}
