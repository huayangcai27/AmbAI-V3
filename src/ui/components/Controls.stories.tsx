import type { Meta, StoryObj } from "@storybook/react-vite"
import { Button } from "./Button"
import { Icon } from "../Icon"
import { CheckTable } from "./CheckTable"

const meta = { title: "AmbAI/IDE", component: Button } satisfies Meta<typeof Button>
export default meta
type Story = StoryObj<typeof meta>
export const LocalHistory: Story = {
  render: () => (
    <section className="svn">
      <div className="actionrow">
        <Button variant="selected" aria-pressed>
          本地 SVN
        </Button>
        <Button>服务器 SVN</Button>
        <input aria-label="本地版本说明" defaultValue="调整采样周期" />
        <Button variant="primary">
          <Icon id="save" />
          保存本地版本
        </Button>
        <Button disabled title="请先勾选要还原的文件">
          还原所选
        </Button>
      </div>
    </section>
  )
}
export const BuildAndDebug: Story = {
  render: () => (
    <div className="toolbar">
      {[
        "translate",
        "build",
        "rebuild",
        "batch",
        "flash",
        "options",
        "debug",
        "break",
        "run",
        "pause",
        "into",
        "over",
        "out",
        "memory",
        "registers"
      ].map((id) => (
        <button title={id} aria-label={id} key={id}>
          <Icon id={id} />
        </button>
      ))}
    </div>
  )
}
export const SoftwareResults: Story = {
  render: () => (
    <CheckTable
      rows={[
        {
          name: "预留字",
          input: "01 03 50 1A 00 01 B4 CD",
          expected: "01 03 02 00 00 B8 44",
          actual: "01 03 02 00 00 B8 44",
          ok: true
        },
        {
          name: "超时示例",
          input: "01 03 50 1A 00 01 B4 CD",
          expected: "01 03 02 00 00 B8 44",
          actual: "无应答",
          ok: false,
          elapsedMs: 500
        }
      ]}
    />
  )
}
