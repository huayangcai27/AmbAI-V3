import {useEffect,useRef,useState,type PointerEvent} from "react"

type Point={x:number;y:number}
const modes=["画笔","箭头","方框","文字","裁剪"] as const
type Mode=typeof modes[number]
function point(e:PointerEvent<HTMLCanvasElement>){
  const c=e.currentTarget,b=c.getBoundingClientRect()
  return {x:Math.round((e.clientX-b.left)*c.width/b.width),y:Math.round((e.clientY-b.top)*c.height/b.height)}
}
export function Sketch({image,name,done}:{image:string;name:string;done:(file:File)=>void}){
  const ref=useRef<HTMLCanvasElement>(null)
  const [mode,select]=useState<Mode>("画笔")
  const [color,tint]=useState("#df453a")
  const [text,type]=useState("")
  const [ready,setReady]=useState(false)
  const [warning,warn]=useState("")
  const stack=useRef<ImageData[]>([])
  const [depth,count]=useState(0)
  const start=useRef<Point|undefined>(undefined)
  const [width,size]=useState(4)
  useEffect(()=>{
    const c=ref.current!,ctx=c.getContext("2d",{willReadFrequently:true})!
    if(!image){ctx.fillStyle="#fff";ctx.fillRect(0,0,c.width,c.height);setReady(true);return}
    const img=new Image()
    img.onload=()=>{
      const scale=Math.min(1,3000/Math.max(img.width,img.height))
      c.width=Math.max(1,img.width*scale);c.height=Math.max(1,img.height*scale)
      ctx.drawImage(img,0,0,c.width,c.height);setReady(true)
    }
    img.onerror=()=>warn("无法解码图片，请重新选择。")
    img.src=image
    return ()=>{img.onload=null;img.onerror=null}
  },[image])
  function restore(img:ImageData){
    const c=ref.current!
    if(c.width!==img.width||c.height!==img.height){c.width=img.width;c.height=img.height}
    c.getContext("2d")!.putImageData(img,0,0)
  }
  function undo(){
    const last=stack.current.pop()
    if(last)restore(last)
    count(stack.current.length);start.current=undefined
  }
  function begin(e:PointerEvent<HTMLCanvasElement>){
    if(!ready||e.button!==0||start.current)return
    if(mode==="文字"&&!text.trim()){warn("请先输入标注文字，然后点击图片放置。");return}
    warn("")
    const c=e.currentTarget,ctx=c.getContext("2d")!,p=point(e)
    const history=stack.current
    history.push(ctx.getImageData(0,0,c.width,c.height))
    while(history.length>1 && (history.length>18||history.reduce((n,x)=>n+x.data.length,0)>96000000))history.shift()
    count(history.length)
    ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=width;ctx.lineCap="round";ctx.lineJoin="round"
    if(mode==="文字"){ctx.font="bold "+(18+width*3)+"px Microsoft YaHei, sans-serif";ctx.fillText(text,p.x,p.y);return}
    start.current=p;c.setPointerCapture(e.pointerId)
    ctx.beginPath();ctx.moveTo(p.x,p.y)
    if(mode==="画笔"){ctx.lineTo(p.x+0.1,p.y);ctx.stroke()}
  }
  function draw(e:PointerEvent<HTMLCanvasElement>,finish=false){
    const a=start.current
    if(!a||!e.currentTarget.hasPointerCapture(e.pointerId))return
    const c=e.currentTarget,ctx=c.getContext("2d")!,p=point(e)
    const x=Math.max(0,Math.min(p.x,c.width)),y=Math.max(0,Math.min(p.y,c.height))
    if(mode==="画笔"){ctx.lineTo(x,y);ctx.stroke()}
    else{
      restore(stack.current.at(-1)!)
      if(mode==="箭头"){
        const angle=Math.atan2(y-a.y,x-a.x)
        ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(x,y)
        for(const n of [-0.55,0.55]){
          ctx.moveTo(x,y);ctx.lineTo(x-(12+width)*Math.cos(angle+n),y-(12+width)*Math.sin(angle+n))
        }
        ctx.stroke()
      }else if(mode==="裁剪"&&finish){
        if(Math.abs(x-a.x)<4||Math.abs(y-a.y)<4)undo()
        else restore(ctx.getImageData(Math.min(a.x,x),Math.min(a.y,y),Math.abs(x-a.x),Math.abs(y-a.y)))
      }else{
        ctx.save()
        if(mode==="裁剪"){ctx.setLineDash([7,5]);ctx.strokeStyle="#008b71"}
        ctx.strokeRect(a.x,a.y,x-a.x,y-a.y);ctx.restore()
      }
    }
    if(finish)start.current=undefined
  }
  return <>
    <div className="pl-bar">{modes.map(m=><button key={m} aria-pressed={mode===m} onClick={()=>select(m)}>{m}</button>)}
      <input type="color" aria-label="画笔颜色" value={color} onChange={e=>tint(e.target.value)}/>
      <input type="range" min={1} max={12} aria-label="线宽" value={width} onChange={e=>size(+e.target.value)}/>
      <button disabled={!depth} onClick={undo}>撤销</button></div>
    {mode==="文字"&&<input placeholder="输入文字，再点击画面放置" maxLength={120} value={text} onChange={e=>type(e.target.value)}/>}
    <div className="pl-sheet"><canvas ref={ref} width={1280} height={720} onPointerDown={begin} onPointerMove={drawEvent=>draw(drawEvent)} onPointerUp={e=>draw(e,true)} onPointerCancel={undo}/></div>
    <footer><small>{warning||(mode==="裁剪"?"拖框后松手即可裁剪，可撤销。":"仅将当前画面添加至草稿")}</small>
      <button className="pl-primary" disabled={!ready||(!image&&!depth)} onClick={()=>ref.current?.toBlob(blob=>{
        if(blob)done(new File([blob],name.replace(/[\\/:*?"<>|]/g,"_").slice(0,90)+".png",{type:"image/png"}))
        else warn("图片生成失败。")
      })}>添加到对话</button></footer>
  </>
}
