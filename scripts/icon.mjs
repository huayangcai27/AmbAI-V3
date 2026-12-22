import fs from "node:fs"
// 与 Agent 侧栏相同的 32×32 品牌图形，缩到任务栏尺寸时保留平滑边缘。
const sizes = [16,20,24,32,40,48,64,96,128,256]
function pixel(n,x,y) {
  let a=0,r=0,g=0,b=0
  for(let j=0;j<8;j++)for(let k=0;k<8;k++){
    const u=(x+(k+.5)/8)*32/n, v=32-(y+(j+.5)/8)*32/n
    if(Math.max(0,Math.abs(u-16)-7)**2+Math.max(0,Math.abs(v-16)-7)**2>81)continue
    const left=15-(v-7)*10/17
    const white=v>=7&&v<=24&&u>=left&&u<=left+5
    const mint=v>=12&&v<=24&&u<=21+(v-12)/2&&u>=(v<=21?21-(v-12)*5/9:20+(v-21)*2/3)
    a++;r+=white?255:mint?112:20;g+=white?255:mint?217:53;b+=white?255:mint?178:47
  }
  return a?Math.round(a*255/64)*0x1000000+Math.round(r/a)*65536+Math.round(g/a)*256+Math.round(b/a):0
}
const header = Buffer.alloc(6 + 16 * sizes.length)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(sizes.length, 4)
let offset = header.length
const images = sizes.map((n, i) => {
  const row = 4 * Math.ceil(n / 32),
    count = n * n * 4
  const image = Buffer.alloc(40 + count + n * row)
  image.writeUInt32LE(40, 0)
  image.writeUInt32LE(n, 4)
  image.writeUInt32LE(2 * n, 8)
  image.writeUInt16LE(1, 12)
  image.writeUInt16LE(32, 14)
  image.writeUInt32LE(count, 20)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const color = pixel(n,x,y)
      image.writeUInt32LE(color, 40 + 4 * (n * y + x))
      if (!color) image[40 + count + y * row + Math.floor(x / 8)] |= 128 >> (x % 8)
    }
  const e = 6 + i * 16
  header[e] = n
  header[e + 1] = n
  header.writeUInt16LE(1, e + 4)
  header.writeUInt16LE(32, e + 6)
  header.writeUInt32LE(image.length, e + 8)
  header.writeUInt32LE(offset, e + 12)
  offset += image.length
  return image
})
fs.mkdirSync("out", { recursive: true })
fs.writeFileSync("out/AmbAI.ico", Buffer.concat([header, ...images]))
