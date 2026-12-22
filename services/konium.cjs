// 离线适配器。只从工具目录加载 Konium 源模块，不拷入工程或安装包。
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const home = path.resolve(process.argv[2])
const src = path.join(home, 'src')
const { buildSync } = require('esbuild')
const result = buildSync({
  platform:'node', format:'cjs', target:'node22', bundle:true, write:false,
  stdin:{ resolveDir:src, loader:'ts', contents:`
    import {readSchDoc} from './formats/altium/schdoc'
    import {compileProject} from './model/compile'
    import {CONNECTION_CODES} from './model/erc'
    import {readFileSync} from 'node:fs'
    import {basename} from 'node:path'
    const [mode,...files]=process.argv.slice(2)
    const pages=files.map(f=>({name:basename(f),doc:readSchDoc(readFileSync(f),basename(f))}))
    const docs=new Map(pages.map(s=>[s.name,s.doc]))
    // 无层次端口时不推断跨页全局标签。全局模式由用户明确指定。
    const auto=pages.some(s=>s.doc.objects.some(o=>o.kind==="sheetentry"))?2:1
    const c=compileProject(pages,{scope:Number(mode)||auto})
    const nets=c.nets.map(net=>{
      const pins=net.pins.map(p=>({sheet:p.ref.sheet,instance:p.inst,ref:p.designator,pad:p.pin,name:p.name,
        type:CONNECTION_CODES[p.electrical]||"Unknown"}))
      const via=[]
      for(const ref of net.refs){
        const o=docs.get(ref.sheet)?.objects[ref.index]
        if(!o)continue
        if(o.kind==="power"||o.kind==="port"||o.kind==="sheetentry"||o.role==="netlabel"){
          via.push({sheet:ref.sheet,kind:o.role||o.kind,name:o.name||o.text})
        }
      }
      return {name:net.name,sheets:net.sheets,pins,via}
    })
    const messages=c.messages.map(m=>({kind:m.kind||"ERC",level:m.level,page:m.sheet,text:m.message}))
    const hierarchy=pages.filter(s=>s.doc.objects.some(o=>o.kind==="sheetentry"||o.kind==="port"||o.kind==="sheetsymbol")).map(s=>s.name)
    process.stdout.write(JSON.stringify({scope:c.scope,nets,messages,hierarchy}))
  `}
})
process.stdout.write(execFileSync(process.execPath,['-',...process.argv.slice(3)],{
  input:result.outputFiles[0].contents,cwd:home,windowsHide:true,maxBuffer:32*1024*1024
}))
