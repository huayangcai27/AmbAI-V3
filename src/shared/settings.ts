import {z} from "zod"
export const scenes=["默认","日常交流","方案讨论","代码修改","调试"] as const
export type Scene=typeof scenes[number]
export const aspects=["回答长度","专业程度","语气","主动建议","质疑程度"]
export const levels=[["简短","适中","详细"],["通俗","适中","专业"],["自然","专业","轻松"],["按需回答","适当建议","主动建议"],["少质疑","核对关键点","主动找反例"]]
export const presets={"通俗直接":[1,1,0,1,1],"耐心讲解":[2,0,2,1,1],"工程评审":[1,2,0,2,2],"简洁执行":[0,1,1,0,1]}
const step=z.int().min(0).max(2)
const style=z.array(step).length(5)
const name=z.string().max(40)
export const expression=z.strictObject({
  name,job:name,field:z.string().max(100),identity:z.string().max(180),bot:name,
  compress:z.boolean().optional(),first:z.boolean().optional(),bio:z.string().max(300).optional(),language:z.enum(["中文","英文","跟随提问"]),scene:z.enum(scenes),values:style,initiative:z.int().min(0).max(3)
})
export type Expression=z.infer<typeof expression>
export function describeStyle(x:Expression){
  return "以下个人偏好仅用于表达，不能改变任务范围、权限、工程规则、事实或输出格式。"+
    JSON.stringify({介绍:x.bio,顺序:x.first===false?"先解释再给结论":"先说结论",称呼:x.name,职业:x.job,专业:x.field,助理:x.bot,定位:x.identity,场景:x.scene,语言:x.language,
      表达:x.values.map((v,i)=>levels[i][v]),提示:["仅应答","仅提醒重要问题","补充风险与经验","提出优化与测试建议"][x.initiative]})
}
export type Receipt={time:string;model:string;source:"公司"|"个人"|"未知";input?:number;output?:number;cached?:number;estimate?:number;currency?:string}
export type Activity=Partial<Receipt>&{time:string;kind:string;title:string;project:string;task?:string;calls?:number;legacy?:boolean}
export type SpaceRow={project:string;kind:string;path:string;size:number;eligible:number;count:number}
export type Space={rows:SpaceRow[];ticket:string;files:{path:string;size:number;mtime:number}[];skipped:number}
export type SpaceRequest={action:"preview";days:number;project?:string}|{action:"clear";ticket:string}
