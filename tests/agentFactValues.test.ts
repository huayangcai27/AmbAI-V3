import { expect,it } from "vitest"
import { collectLines,compactFacts } from "../src/main/agentFacts"
import { extractValues,factIntent,supportsAnswer } from "../src/main/agentFactValues"

function parse(text:string,query="默认通讯波特率"){
  const lines=new Map([["app.c",collectLines(query,text)]])
  const facts=compactFacts(query,lines,{"app.c":"test"})
  return facts?extractValues(facts):[]
}

const serial=[
  "static void params_load_defaults(void) {",
  "Param.md_baud = 4; /* 旧注释 4800 */",
  "}",
  "#define UART2_BAUD 57600U",
  "switch (baudrate_code) {",
  "case 4U:",
  "return 19200U;",
  "case 5U: return 38400U;",
  "}",
  "bsp_uart_set_baud_code(COM1, Param.md_baud);",
  "bsp_uart_set_baud(COM2, UART2_BAUD);"
].join("\n")

it("严格限定查值问法，追问须有相同类型的先前主题",()=>{
  for (const q of ["这个项目的默认通讯波特率是多少","帮我查一下默认通讯波特率？","本工程出厂波特率为多少？","默认波特率多少？","通讯波特率默认是多少"])
    expect(factIntent(q)).toBe("baud:default")
  expect(factIntent("下行出厂默认波特率多少？")).toBe("baud:down")
  expect(factIntent("那下行呢？","baud:up")).toBe("baud:down")
  expect(factIntent("那 COM2 呢？","baud:default")).toBe("baud:com2")
  expect(factIntent("默认 Modbus 从站地址是多少")).toBe("address:default")
  expect(factIntent("那 COM2 呢？")).toBeUndefined()
  expect(factIntent("那下行呢？","address:default")).toBeUndefined()
  for(const q of ["当前波特率是多少","默认速率是多少","改成多少","波特率怎么改","更正，默认波特率是多少","查一下默认波特率和站号",
    "重新查一下默认波特率","不要读工程，默认波特率是多少","为什么是默认波特率","设备现在的默认波特率是多少","COM2 实际波特率呢？","那上行和下行呢？"])
    expect(factIntent(q,"baud:default"),q).toBeUndefined()
})

it("依据出厂编码、转换分支和接口调用判断默认值，保留证据行号，修改参数重新计算",()=>{
  const [main,com1,com2]=parse(serial)
  expect(main).toMatchObject({key:"baud:default",value:19200,unit:"bps"})
  expect(com1.value).toBe(main.value)
  expect(com2).toMatchObject({key:"baud:com2",value:57600})
  expect(main.detail).toContain("app.c:7")
  expect(com2.detail).toContain("app.c:11")
  expect(parse(serial.replace("baud = 4","baud = 5"))[0].value).toBe(38400)
  expect(supportsAnswer(main,"默认主口 COM1 为 19200 bps。")).toBe(true)
  expect(supportsAnswer(main,"COM2 默认 19200 bps。")).toBe(false)
  expect(supportsAnswer(main,"默认可能是 19200 bps")).toBe(false)
  expect(supportsAnswer(main,"默认主口 19200，现在是 57600。")).toBe(false)
  expect(supportsAnswer(main,"19200.5 bps")).toBe(false)
})

it("拒绝映射冲突、当前参数、无出厂值声明和缺少生效点的证据",()=>{
  for(const bad of [
    serial.replace("case 5","case 4"),
    serial.replace("return 19200U","return calculated"),
    serial.replace("params_load_defaults","params_restore"),
    serial.replace("COM1, Param.md_baud","COM1, Param.old_baud"),
    serial.replace("= 4;","= 04;")
  ])expect(parse(bad)).toEqual([])
  expect(parse(serial+"\n#define UART2_BAUD 2400").some(f=>f.key==="baud:com2")).toBe(false)
})

it("双向值根据宏与零基数组推导，不根据字段名猜测；同时校验方向和值",()=>{
  const body=[
    "#define UPSTREAM_BAUD_DEFAULT 2",
    "#define DOWNSTREAM_BAUD_DEFAULT 1",
    "static void Params_SetDefault(void) {",
    "Sys.baudhost = UPSTREAM_BAUD_DEFAULT;",
    "Sys.baudup = DOWNSTREAM_BAUD_DEFAULT;",
    "}",
    "uint32_t BaudTable[3] = {1200,9600,19200};",
    "usart_init(PORT_A, BaudTable[Sys.baudhost], stop);",
    "usart_init(PORT_B, BaudTable[Sys.baudup], stop);"
  ].join("\n")
  const [main,up,down]=parse(body)
  expect(main).toMatchObject({key:"baud:default",value:19200,otherValue:9600})
  expect(up.key).toBe("baud:up")
  expect(down.key).toBe("baud:down")
  expect(supportsAnswer(main,"下行 9600，上行 19200")).toBe(true)
  expect(supportsAnswer(main,"上行 9600，下行 19200")).toBe(false)
  expect(supportsAnswer(main,"上行 19200")).toBe(false)
  expect(supportsAnswer(down,"上行 9600")).toBe(false)
  expect(parse(body.replace("[Sys.baudhost]","[Sys.baudother]"))).toEqual([])
})

it("默认地址只采用出厂赋值，忽略数据帧、寄存器地址等其他来源",()=>{
  const addr=(v:number)=>parse("static void Params_SetDefault(void)\n{\nParam.md_addr = "+v+";\n}\nexpected_addr = 3;","默认从站地址")
  const [station]=addr(17)
  expect(station).toMatchObject({key:"address:default",value:17})
  expect(supportsAnswer(station,"默认地址为 17。")).toBe(true)
  expect(supportsAnswer(station,"默认地址为 117。")).toBe(false)
  expect(addr(255)).toEqual([])
})

it("拒绝错归到默认函数的相邻赋值、函数声明和条件语句",()=>{
  for(const next of ["}\nstatic void Restore(void)\n{", "if (custom)", "if (custom) {", "return;"])
    expect(parse(serial.replace("Param.md_baud = ",next+"\nParam.md_baud = "))).toEqual([])
  expect(parse(serial.replace("(void) {","(void);"))).toEqual([])
})

it("保留头文件保护和已确认的接口开关，遇到未解析条件则放弃直接取值",()=>{
  const guarded="#ifndef UART_CONFIG_H\n#define UART_CONFIG_H\n"+serial+"\n#endif"
  expect(parse(guarded)[0].value).toBe(19200)
  for(const condition of ["#if BOARD_A","#ifdef OTHER","#ifndef REVISION","#if 0\n#elif UNKNOWN"])
    expect(parse(guarded.replace("Param.md_baud = 4;",condition+"\nParam.md_baud = 4;\n#endif"))).toEqual([])
  const branch=guarded.replace("bsp_uart_set_baud(COM2, UART2_BAUD);","#if UART2_FIFO_EN == 1\nbsp_uart_set_baud(COM2, UART2_BAUD);\n#endif")
  expect(parse(branch)).toEqual([])
  expect(parse(branch.replace("#define UART_CONFIG_H","#define UART_CONFIG_H\n#define UART2_FIFO_EN 0")).some(v=>v.key==="baud:com2")).toBe(false)
  expect(parse(branch.replace("#define UART_CONFIG_H","#define UART_CONFIG_H\n#define UART2_FIFO_EN 1"))[2].value).toBe(57600)
})
