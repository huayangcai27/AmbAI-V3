export const fields = {
  mcu: "MCU",
  hardware: "原理图与硬件",
  pins: "引脚",
  clock: "时钟",
  peripherals: "外设",
  serial: "通信与波特率",
  sensors: "传感器规格",
  protocol: "协议与地址表",
  memory: "Flash 布局",
  limits: "软件约束",
  reference: "审核说明"
}
export type Key = keyof typeof fields
export const keys = Object.keys(fields) as Key[]
export interface Fact {
  value: string
  source: string
  confirmed: boolean
  time: string
}
export interface Blueprint {
  target: string
  facts: Record<Key, Fact>
}
