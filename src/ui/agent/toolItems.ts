// 页面和斜杠命令使用同一个标识，任务面板限定在当前对话。
type ToolItem = { id: string; label: string; project?: boolean; task?: boolean }
export const toolGroups: { name: string; items: ToolItem[] }[] = [
  {
    name: "当前任务",
    items: [
      { id: "summary", label: "任务摘要", task: true },
      { id: "sideChat", label: "侧边对话", task: true },
      { id: "changes", label: "代码变更", task: true },
      { id: "verification", label: "验证结果", task: true }
    ]
  },
  {
    name: "工程管理",
    items: [
      { id: "standard", label: "项目概览", project: true },
      { id: "keilTree", label: "Keil 工程树（只读）", project: true },
      { id: "config", label: "固件与目标", project: true },
      { id: "checks", label: "结构检查", project: true },
      { id: "plan", label: "迁移预览", project: true },
      { id: "copies", label: "工程备份", project: true },
      { id: "hardware", label: "硬件设计", project: true },
      { id: "materials", label: "需求与协议", project: true },
      { id: "knowledge", label: "工程分析与知识", project: true },
      { id: "permissions", label: "资料授权", project: true },
      { id: "rules", label: "工程专属规则", project: true },
      { id: "blueprint", label: "工程蓝图", project: true }
    ]
  },
  {
    name: "验证与发布",
    items: [
      { id: "versions", label: "SVN 版本管理", project: true },
      { id: "tests", label: "测试中心", project: true },
      { id: "delivery", label: "验证与本地发布", project: true },
      { id: "replay", label: "软件回归", project: true },
      { id: "projectSimulation", label: "项目模拟测试", project: true },
      { id: "bench", label: "实物仪表测试", project: true },
      { id: "device", label: "调试计划", project: true },
      { id: "debug", label: "调试会话", project: true },
      { id: "build", label: "构建日志", project: true },
      { id: "checkpoints", label: "任务检查点", project: true },
      { id: "toolRecords", label: "工具归档", project: true },
      { id: "reports", label: "报告与记录", project: true },
      { id: "backups", label: "文件备份", project: true }
    ]
  },
  { name: "公共功能", items: [
    { id: "resourceCenter", label: "资源中心" },
    { id: "wizard", label: "新建产品工程" },
    { id: "utilities", label: "通用工具" },
    { id: "trace", label: "报文分析" },
    { id: "simulation", label: "模拟串口" },
    { id: "toolHistory", label: "工具历史" }
  ] },
  { name: "项目资源", items: [
    { id: "platform", label: "平台与依赖", project: true },
    { id: "resources", label: "工程资料", project: true }
  ] },
  { name: "系统设置", items: [{ id: "settings", label: "工具路径" }] }
]
export const toolItems = toolGroups.flatMap((group) => group.items)
