import {create} from "zustand"
import {put,readLocal} from "./store"

export const skins={cat:"松墨猫猫",dog:"暖杏狗狗",white:"极简白",black:"极简黑"}
export type Skin=keyof typeof skins
export const choices={...skins,system:"跟随系统"}
export type Choice=keyof typeof choices
const media=globalThis.matchMedia?.("(prefers-color-scheme:dark)")
function read(){
  const saved=readLocal<string>("studio.skin","cat")
  const choice:Choice=Object.hasOwn(choices,saved)?saved as Choice:"cat"
  const skin:Skin=choice==="system"?media?.matches?"black":"white":choice
  return {skin,choice}
}
export const useSkin=create(read)
export function previewTheme(choice?:Choice){
  if(!choice)return sync()
  useSkin.setState({skin:choice==="system"?media?.matches?"black":"white":choice})
}
function sync(){useSkin.setState(read())}
export function choose(choice:Choice){
  put("studio.skin",choice)
  sync()
}
media?.addEventListener("change",sync)
globalThis.window?.addEventListener("storage",e=>{if(e.key==="next.studio.skin")sync()})
