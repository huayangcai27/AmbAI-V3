import { DatabaseSync } from "node:sqlite"
import type { SearchHit } from "../shared/agentKnowledge"

// 标识符保留原词，补充驼峰、下划线、中文二元词和等价数值。只在检索时做归一化。
const domains = [
  "温度 测温 温升 temp temperature ntc", "报警 告警 警报 alarm warning", "延时 延迟 delay timeout",
  "波特率 波特 baud baudrate", "串口 串行 uart usart rs485", "通讯 通信 comm communication",
  "看门狗 喂狗 wdt iwdt wwdt iwdg wwdg watchdog clrwdt clearwdt", "复位 重启 reset reboot",
  "电流 current amp", "电压 voltage volt", "功率 power watt", "校验 crc parity checksum",
  "采样 采集 sample sampling adc", "滤波 平滑 filter median", "阈值 门限 threshold limit critical",
  "寄存器 寄存 地址 映射 register reg addr address modbus", "引脚 管脚 端口 gpio pin port",
  "指示灯 闪烁 led blink", "保存 写入 存储 save write store", "版本 version softversion",
  "编号 softcode", "初始化 init initialize", "中断 irq handler isr", "定时器 定时 timer tmr",
  "升级 更新 upgrade update iap", "从站 从机 slave", "频率 时钟 clock freq", "扇区 sector flash"
].map(group=>group.split(" "))
const concepts = new Map<string,string>()
domains.forEach((words,i)=>words.forEach(w=>concepts.set(w,"concept"+i)))
function features(text:string){
  const terms=new Set<string>()
  function add(word:string){
    const key=word.toLowerCase()
    terms.add(key)
    const concept=concepts.get(key) ?? (/^baud[a-z0-9]+$/.test(key) ? concepts.get("baud") : undefined)
    if(concept)terms.add(concept)
  }
  for(const m of text.matchAll(/0x[\da-f]+|[a-z_]\w*|\d+|[\u3400-\u9fff]+/gi)){
    const word=m[0]
    if(/^\d/.test(word)){
      add(word)
      if(word.length<=16 && Number.isSafeInteger(Number(word)))add("num"+Number(word))
    }else if(/^[a-z_]/i.test(word)){
      add(word)
      for(const part of word.replace(/([a-z])([A-Z])/g,"$1 $2").replace(/([A-Z])([A-Z][a-z])/g,"$1 $2").split(/[\s_]+/))
        if(part.length>1)add(part)
    }else{
      if(word.length===1)add(word)
      for(let i=0;i<word.length-1;i++){
        add(word.slice(i,i+2))
        if(concepts.has(word.slice(i,i+3)))add(word.slice(i,i+3))
      }
    }
  }
  for(const m of text.matchAll(/\bGPIO_?([A-K])\b[^;\n]{0,90}?\bGPIO_PINS?_(\d{1,2})\b/gi))add("p"+m[1]+m[2])
  for(const m of text.matchAll(/\b(?:gpio|p)([a-k])[_ ]?(?:pins?_?)?(\d{1,2})\b/gi))add("p"+m[1]+m[2])
  return terms
}
function queryTerms(query:string){
  const words=features(query.replace(/帮我|请问|一下|哪里|怎么|什么|这个|哪个|多少|是否|为什么|如何|查找|查询|分析|调用|定义|关系|引用|相关|修改|工程|变量|函数|位置|影响|检查|请|的|在|是|和|了|与|被|吗/g," "))
  return new Set([...(words.size?words:features(query))].filter(w=>w!=="_" && w.length<=128).slice(0,48))
}
function similarity(query:Set<string>,d:Set<string>){
  let dot=0,qn=0,dn=0
  for(const t of query)qn+=t.startsWith("concept")?4:1
  for(const t of d){
    const v=t.startsWith("concept")?4:1
    dn+=v
    if(query.has(t))dot+=v
  }
  return dot/Math.sqrt(qn*dn||1)
}
function ranges(line:string){
  const pairs:number[][]=[]
  for(const m of line.matchAll(/\b(0x[\da-f]{1,8}|\d{1,10})\s*(?:-|~|～|至|–|—|\.\.)\s*(0x[\da-f]{1,8}|\d{1,10})\b/gi))
    if(+m[1]<=+m[2])pairs.push([+m[1],+m[2]])
  return pairs
}
function addressMatch(text:string,terms:Set<string>){
  if(!/[-~～至–—]|\.\./.test(text))return false
  return ranges(text).some(([lo,hi])=>[...terms].some(t=>/^num\d+$/.test(t)&&lo<=+t.slice(3)&&hi>=+t.slice(3)))
}
const cellText=(line:string)=>line.replace(/^\[工作表 .*? 第 \d+ 行\] /,"")
// 区分代码与注释/字符串。只报告静态候选，不从文本推断宏开关和运行时调用。
function sourceLines(source:string){
  return source.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*|"(?:\\.|[^\n"\\])*"|'(?:\\.|[^\n'\\])*'/g,
    match=>match.replace(/[^\n]/g," ")).split("\n")
}
function classify(line:string,next:string,words:Set<string>){
  const define=/^\s*#\s*define\s+(\w+)/.exec(line)
  if(define&&words.has(define[1].toLowerCase()))return "宏定义"
  for(const m of line.matchAll(/[a-zA-Z_]\w*/g)){
    const id=m[0],prev=line.slice(0,m.index),rest=line.slice(m.index!+id.length).trimStart()
    if(!words.has(id.toLowerCase()))continue
    if(rest.startsWith("(")){
      if(prev.trim()&&/^\s*[\w\s*]+$/.test(prev)&&!/\b(?:return|if|while|switch|for|sizeof)\b/.test(prev)){
        if(/\)\s*\{/.test(rest+" "+next))return "函数定义"
        if(/\)\s*;/.test(rest))return "函数声明"
      }
      if(!/^\s*#/.test(line))return "调用候选"
    }
    if(/^(?:\[[^\]]*\]\s*)?(?:=(?!=)|[+\-*/&|^]=|\+\+|--)/.test(rest))return "赋值候选"
    if(prev.trim()&&/^\s*[\w\s*]+$/.test(prev)&&/^[;[,]/.test(rest))return "声明候选"
    return "代码引用"
  }
  return "文本匹配"
}
export type Entry={digest:string;code:boolean;warning:string;text:string}
type Row={file:string;line:number;body:string;clean:string;place:string;tokens:string;weight:number}
type Result=SearchHit & {score:number}
function historyExcerpt(lines:string[],hit:number,offset:number){
  // 同一条记录内带回选项、相邻的确认/更正和原始位置。节选不能独立充当已确认的决定。
  const from=Math.max(0,hit-2)
  let to=Math.min(lines.length,hit+4)
  // 选项列表往往占多行，优先带回紧邻列表的短答。仅展示同一来源，不据此猜测已生效版本。
  for(let i=to;i<Math.min(lines.length,hit+12);i++){
    if(/^(?:[^\n]{0,18}[:：]\s*)?(?:其他都确认|其余都确认|最终确认|改为|以.{1,40}为准|[0-9.]*\s*选[择用]?\s*[A-Z]|[A-D][。．、\s]*$)/i.test(lines[i])){
      to=i+1
      break
    }
    if(lines[i].length>500||/[?？]\s*$/.test(lines[i]))break
  }
  const text=lines.slice(from,to).map((body,j)=>{
    const i=from+j
    if(i!==hit)return body.length<=500?body:body.slice(0,230)+" … "+body.slice(-260)
    const start=Math.max(0,offset-150),end=offset+1500
    return (start?"… ":"")+body.slice(start,end)+(body.length>end?" … "+body.slice(Math.max(end,body.length-320)):"")
  }).join("\n")
  return {text,place:"检索文本第 "+(from+1)+"–"+to+" 行 · 命中第 "+(hit+1)+" 行"}
}
export function rankTexts(query:string,items:{name:string;text:string;task?:string}[],kind:string){
  const terms=queryTerms(query)
  const literal=query.trim().toLowerCase()
  const hits:Result[]=[]
  for(const item of items){
    const body=item.text.slice(-160000)
    const lines=body.split("\n")
    // 有原词时只在该来源的原词窗口内排序，再用同义词和等价数值补充其他来源。
    const literalOnly=!!literal && !literal.includes("\n") && body.toLowerCase().includes(literal)
    let best=0,hit=0,offset=0,layer="相关词"
    for(const [i,line] of lines.entries()){
      if(literalOnly&&!line.toLowerCase().includes(literal))continue
      // 对长消息分窗匹配，避免后半段已确认条件没有参与排序。
      for(let at=0;at<line.length;at+=980){
        const text=line.slice(at,at+1500)
        if(literalOnly&&!text.toLowerCase().includes(literal))continue
        const range=addressMatch(text,terms)
        const score=similarity(terms,features(text))+(range?1:0)+(literalOnly?3:0)
        if(score>0&&score>=best){
          best=score;hit=i;offset=at
          layer=literalOnly?"原词":range?"地址区间":"相关词"
        }
        if(at+1500>=line.length)break
      }
    }
    if(best){
      const excerpt=historyExcerpt(lines,hit,offset)
      hits.push({score:best,file:item.name,line:hit+1,kind,task:item.task,text:excerpt.text,place:layer+" · "+excerpt.place})
    }
  }
  return hits.sort((a,b)=>b.score-a.score).slice(0,40)
}

export class ProjectIndex {
  private db:DatabaseSync
  constructor(file:string){
    const db=this.db=new DatabaseSync(file)
    try{
      db.exec("PRAGMA busy_timeout=2000; PRAGMA synchronous=NORMAL;"+
        "CREATE TABLE IF NOT EXISTS files(file TEXT PRIMARY KEY,digest TEXT,warning TEXT);"+
        "CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(tokens, file UNINDEXED,line UNINDEXED,body UNINDEXED,clean UNINDEXED,place UNINDEXED);"+
        "CREATE TABLE IF NOT EXISTS owners(file TEXT,id INTEGER PRIMARY KEY);CREATE INDEX IF NOT EXISTS by_file ON owners(file);"+
        "CREATE TABLE IF NOT EXISTS intervals(id INTEGER,lo INTEGER,hi INTEGER);CREATE INDEX IF NOT EXISTS by_passage ON intervals(id)")
      // v2 识别连写的波特率字段，旧索引按当前授权重新建立。
      if(this.db.prepare("PRAGMA user_version").get()?.user_version!==2)
        this.db.exec("BEGIN; UPDATE files SET digest=''; PRAGMA user_version=2; COMMIT")
    }catch(e){db.close();throw e}
  }
  close(){this.db.close()}
  purge(){
    this.db.exec("BEGIN; DELETE FROM intervals; DELETE FROM owners; DELETE FROM passages; DELETE FROM files; COMMIT; VACUUM")
  }
  files(){return this.db.prepare("SELECT * FROM files").all() as {file:string;digest:string;warning:string}[]}
  private remove(file:string){
    this.db.prepare("DELETE FROM passages WHERE rowid IN (SELECT id FROM owners WHERE file=?)").run(file)
    this.db.prepare("DELETE FROM intervals WHERE id IN (SELECT id FROM owners WHERE file=?)").run(file)
    this.db.prepare("DELETE FROM owners WHERE file=?").run(file)
    this.db.prepare("DELETE FROM files WHERE file=?").run(file)
  }
  replace(file:string,doc?:Entry){
    const db=this.db
    db.exec("BEGIN")
    try{
      this.remove(file)
      if(doc){
        const insert=db.prepare("INSERT INTO passages VALUES(?,?,?,?,?,?)")
        const owner=db.prepare("INSERT INTO owners VALUES(?,?)")
        const range=db.prepare("INSERT INTO intervals VALUES(?,?,?)")
        const lines=doc.text.split("\n"),clean=doc.code?sourceLines(doc.text):[]
        let place=""
        for(let start=0;start<lines.length;){
          let end=start
          const label=/^\[([^\]]{1,120})\]/.exec(lines[start])
          if(!doc.code&&label)place=label[1]
          do{end++}while(end<lines.length&&end-start<10&&(doc.code||!lines[end].startsWith("[")))
          const body=lines.slice(start,end).join("\n")
          if(body.trim()){
            const tokens=[...features(/\.xlsx$/i.test(file)?cellText(body):body)].join(" ")
            const id=insert.run(tokens,file,start+1,body,doc.code?clean.slice(start,end).join("\n"):null,place).lastInsertRowid
            owner.run(file,id)
            if(!doc.code)for(const [lo,hi] of ranges(body))range.run(id,lo,hi)
          }
          start=end
        }
        db.prepare("INSERT INTO files VALUES(?,?,?)").run(file,doc.digest,doc.warning)
      }
      db.exec("COMMIT")
    }catch(e){db.exec("ROLLBACK");throw e}
  }
  search(query:string){
    const words=queryTerms(query)
    if(!words.size)return []
    const sql="SELECT file,line,body,clean,place,tokens,"
    const rows=this.db.prepare(sql+"bm25(passages) AS weight FROM passages WHERE passages MATCH ? ORDER BY weight LIMIT 320")
      .all([...words].map(x=>'"'+x+'"').join(" OR ")) as Row[]
    for(const term of words)if(/^num\d+$/.test(term)){
      rows.push(...this.db.prepare(sql+"0 AS weight FROM passages WHERE rowid IN (SELECT id FROM intervals WHERE lo<=? AND hi>=?) LIMIT 60").all(+term.slice(3),+term.slice(3)) as Row[])
    }
    const hits=new Map<string,Result>()
    const literal=query.trim().toLowerCase()
    const ids=new Set(literal.match(/[a-z_]\w*/g)||[])
    const field=/\b([a-z_]\w*)\s*(?:\.|->)\s*([a-z_]\w*)/i.exec(query)
    const wanted=[...words].filter(t=>t.startsWith("concept"))
    const numbers=[...words].filter(t=>/^num\d+$/.test(t))
    const symbol=/^[a-z_]\w*$/i.test(literal)&&!concepts.has(literal)&&!/^p[a-k]\d\d?$/.test(literal)
    for(const row of rows){
      const lines=row.body.split("\n"),clean=row.clean?.split("\n")
      const vec=similarity(words,new Set(row.tokens.split(" ")))
      for(const [offset,part] of lines.entries()){
        const line=part.trim()
        if(!line)continue
        // 区分寄存器值与提取器标注的工作表行号，避免把第 128 行错当地址 128。
        const sheet=/\.xlsx$/i.test(row.file)
        const content=sheet?cellText(line):line
        const exact=(!sheet||!/^\d+$/.test(literal))&&content.toLowerCase().includes(literal)
        const interval=!clean&&addressMatch(content,words)
        const tokens=features(content)
        const match=similarity(words,tokens)
        if(!match&&!exact&&!interval)continue
        if(symbol&&!tokens.has(literal))continue
        const related=ids.size?ids:new Set([...tokens].filter(t=>wanted.length&&[...features(t)].some(x=>wanted.includes(x))))
        const kind=clean?classify(clean[offset],clean[offset+1]||"",field?new Set([field[2].toLowerCase()]):related):interval?"地址区间":"资料"
        const coverage=wanted.filter(t=>tokens.has(t)).length
        // 参数查询应同时召回出厂赋值、枚举映射和使用点，避免只命中通用串口初始化。
        const baud=words.has(concepts.get("baud")!) && tokens.has(concepts.get("baud")!)
        const mapping=/switch\s*\([^)]*baud\w*(?:code|idx|index)|baud\w*\s*\[\d*\]\s*=|(?:uart|usart)\w*init\s*\(.*baud/i
        const parameter=baud ? 5 + (mapping.test(line) ? 11 : 0) +
          (/\b(?:com|uart)\d+\b.*baud|baud.*\bbps\b/i.test(line) ? 5 : 0) +
          (/可配置|可设置|可调|可修改|固定地址/.test(line) ? 6 : 0) + (/默认|缺省|出厂|default|固定/i.test(line) ? 4 : 0) +
          (/baud\w*\s*(?:=(?!=)|\[)|baud\w*code\s*\(/i.test(line) ? 3 : 0) : 0
        const score=parameter+match*4+vec+Math.min(1,-row.weight/8)+(exact?4:0)+(interval?4:0)+
          (sheet&&numbers.length&&(interval||numbers.some(n=>tokens.has(n)))?8:0)+
          (wanted.length?coverage*6/wanted.length:0)+
          (/定义/.test(kind)?3:/赋值|调用/.test(kind)?1.4:0)
        const hit={score,file:row.file,line:row.line+offset,kind,place:row.place,text:line.slice(0,600)}
        hits.set(row.file+"\0"+hit.line,hit)
      }
    }
    return [...hits.values()].sort((a,b)=>b.score-a.score||a.file.localeCompare(b.file)||a.line-b.line)
  }
}
