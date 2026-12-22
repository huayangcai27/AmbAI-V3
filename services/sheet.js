// 固定的 Konium 只读脚本。不执行原理图内的表达式。
for (const part of sheet.parts) print("COMP " + JSON.stringify([part.designator,part.comment,part.footprint,part.libRef]))
for (const name of sheet.nets) {
  const pins = []
  for (const p of sheet.net(name).pins) pins.push([p.part,p.pin,p.name])
  print("NET " + JSON.stringify([name,pins]))
}
