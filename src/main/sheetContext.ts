// 解析器已过滤隐藏行列。基于连续可见的坐标划分区域，表头仅作原文参考，不生成新的寄存器事实。
type Block = { first:number; data:number; end:number }
const field = /地址|寄存器|参数|名称|序号|功能码|说明|含义|范围|类型|格式|权限|读写|倍率|系数|单位|长度|字节|数值|默认值|精度|偏移|字序|大小端|address|register|name|description|unit|scale|access|type|offset/i
const rowLabel = /^\[工作表 ([^\]]+) 第 (\d+) 行\] (.*)$/
function sections(rows:string[]) {
  const blocks:Block[]=[]
  let sheet="",last=0,block:Block|undefined
  for(const [i,line] of rows.entries()){
    const m=rowLabel.exec(line)
    if(!m){block=undefined;continue}
    const index=Number(m[2])
    const cells=m[3].split(/\s\|\s(?=[A-Z]{1,3}\d+ )/).map(v=>v.replace(/^[A-Z]{1,3}\d+ /,"").trim())
    const numeric=cells.some(v=>/^(?:0x[\da-f]+|[+-]?\d+(?:\.\d+)?)(?:\s|$|[-~～至—])/i.test(v))
    const fields=cells.filter(v=>field.test(v)).length
    const heading=!numeric && (fields>=2 || (fields>0 && /（合并 /.test(line)))
    if(!block || sheet!==m[1] || index!==last+1 ||
        (heading && block.data<i) || (cells.length===1 && /（合并 /.test(line) && block.data<i)){
      block={first:i,data:i,end:i}
      blocks.push(block)
    }
    // 多级标题可包含跨列表名和子列单位。无可靠依据时不将首条数据当表头。
    if(block.data===i && i-block.first<6 && !numeric &&
      (heading || /（合并 /.test(line) || (fields>0 && cells.length>1)))block.data++
    block.end=i+1
    sheet=m[1]
    last=index
  }
  return blocks
}

// 对话附件分段时重复表头。空间不足保留所有原始行，不能为了重复信息挤掉末尾数据。
export function repeatSheetHeaders(text:string,limit:number){
  const rows=text.split("\n")
  let remaining=limit-text.length
  for(const {first,data,end} of sections(rows)){
    if(first===data||data+50>=end)continue
    const headers="[分段表头参考]\n"+rows.slice(first,data).join("\n")+"\n"
    for(let i=data+50;i<end;i+=50){
      if(headers.length>remaining)break
      rows[i]=headers+rows[i]
      remaining-=headers.length
    }
  }
  return rows.join("\n")
}

// 搜索选段的 start/end 始终对应原始提取行，前置的表头由原始坐标独立标识。
export function sheetPassage(rows:string[],line:number,limit:number){
  const hit=line-1
  const block=sections(rows).find(b=>b.first<=hit && hit<b.end)
  if(!block)return
  const {first,data,end}=block
  const headers=hit>=data?rows.slice(first,data):[]
  const prefix=headers.length?"[表头参考]\n"+headers.join("\n")+"\n":""
  let size=prefix.length+rows[hit].length
  if(size>limit)return
  let start=hit,stop=hit+1
  const lower=Math.max(hit>=data?data:first,hit-5)
  while(start>lower && size+rows[start-1].length<limit){
    size+=rows[--start].length+1
  }
  while(stop<Math.min(end,hit+8) && size+rows[stop].length<limit){
    size+=rows[stop++].length+1
  }
  return {start:start+1,end:stop,text:prefix+rows.slice(start,stop).join("\n")}
}
