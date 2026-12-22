export async function writeClipboard(text:string){
  try {
    if(window.ambai?.call){ await window.ambai.call("clipboard",{action:"write",text},""); return true }
    if(navigator.clipboard){ await navigator.clipboard.writeText(text); return true }
  } catch {}
  const active=document.activeElement
  const field=document.createElement("textarea")
  field.value=text; field.setAttribute("readonly",""); field.style.position="fixed"; field.style.opacity="0"
  document.body.append(field); field.select()
  try { return document.execCommand("copy") } catch { return false }
  finally { field.remove(); if(active instanceof HTMLElement)active.focus({preventScroll:true}) }
}
export async function readClipboard(){
  try {
    if(window.ambai?.call)return await window.ambai.call("clipboard",{action:"read"},"")
    if(navigator.clipboard)return await navigator.clipboard.readText()
  } catch {}
  return ""
}
