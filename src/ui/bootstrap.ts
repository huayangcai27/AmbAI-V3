// 单窗口启动路径：index.html → bootstrap → agent/App.tsx（独立会话窗口走 ConversationWindow）。
// 已移除 IDE 入口、编辑器语言包预载与角色切换；所有工作都在 AmbAI 主窗口内完成。
async function bootstrap() {
  const { conversation } = await window.ambai.call("surface", {}, "")
  document.documentElement.dataset.mode = "agent"
  document.documentElement.lang = "zh-CN"
  if (conversation) {
    const { showConversation } = await import("./agent/ConversationWindow")
    showConversation(conversation)
    return
  }
  await import("./agent/App")
}

bootstrap().catch((e) => {
  document.body.textContent = String(e)
})
