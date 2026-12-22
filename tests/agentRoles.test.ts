import { describe, expect, it } from "vitest"
import { decideReception, mayDelegate, historyOf, runRoles } from "../src/main/agentRoles"

type Input = Parameters<typeof runRoles>[0]
type Call = Parameters<Input["cli"]["run"]>[0]
const source = "int x = 1;\r\nint y = 2;\r\n"
const plan = {
  action: "change",
  answer: "生成候选",
  plan: "修改 src/main.c 的两个初值，重新检查编译。",
  tool: ""
}
const first = { file: "src/main.c", old: "int x = 1;\n", replacement: "int x = 2;\n" }
const second = { file: "src/main.c", old: "int y = 2;", replacement: "int y = 3;" }
const candidate = { summary: "仅调整两个初值。", patches: [second, first] }
const approval = { approved: true, summary: "逐项核对后同意。" }

// 故意让模拟模型在只读任务也建议改动，验证本地边界独立于模型判断。
function fixture(...answers: unknown[]) {
  const controller = new AbortController()
  const calls: Call[] = []
  const events: Parameters<Input["emit"]>[] = []
  const input: Input = {
    cli: {
      async run(args) {
        calls.push(args)
        args.log("正在生成")
        const next = answers.shift()
        return typeof next === "string" ? next : JSON.stringify(next)
      }
    },
    draft: {
      text: "修改 src/main.c 中两个初值",
      selections: [],
      attachments: [],
      refs: [],
      correct: false,
      options: { model: "test-model", effort: "high", isolated: false, review: false }
    },
    history: [
      { role: "用户", text: "过去的提问", time: "" },
      { role: "实施", text: "既往证据不外送", time: "", evidence: true }
    ],
    context: "文件 src/main.c\n" + source,
    images: [],
    allowed: ["src/main.c"],
    sources: { "src/main.c": source },
    extensions: { skills: [], mcp: [] },
    signal: controller.signal,
    emit: (...args) => {
      events.push(args)
    }
  }
  return { controller, calls, input, events }
}

describe("项目事实笔记 · 同次回答",()=>{
  const bound={attachments:0,selections:0,refs:0,goal:false,transfer:false,comparison:false}
  const note={kind:"static",key:"任务定时器周期",value:"250",unit:"ms",answer:"定时器周期为 250 ms。",
    aliases:["定时器多久触发一次？","任务的定时周期是多少？"],sources:[{file:"src/timer.c",line:8}]}
  const answer=note.answer+"\n【核对依据】\nsrc/timer.c:8 PERIOD_MS = 250"
  const direct={mode:"answer",topic:0,corrects:0,title:"定时周期",answer}
  function project(output:unknown){
    const f=fixture(output)
    f.input.assistant=true
    f.input.draft.text="任务定时器周期是多少？"
    f.input.context="src/timer.c\n8 | const int PERIOD_MS = 250;"
    f.input.root="project"
    return f
  }
  it("接待直答时同轮附带多项候选，模型进度和正文不含原始笔记",async()=>{
    const notes=[note,{...note,key:"定时器作用",kind:"explanation"}]
    const {input,calls,events}=project({...direct,notes})
    const choice=await decideReception(input,[],true,bound)
    expect(choice).toEqual({...direct,notes})
    expect(calls).toHaveLength(1)
    expect(calls[0].schema).toMatchObject({type:"object",properties:{notes:{type:"array"}}})
    expect(calls[0].reception).toBe(true)
    expect(JSON.stringify([events,choice.answer])).not.toContain("aliases")
  })
  it("首项来源不合法或模型仅作澄清时，丢弃候选且不追加请求",async()=>{
    const {input,calls}=project({...direct,notes:[{...note,sources:[{file:"src/timer.c",line:0}]},note]})
    expect(await decideReception(input,[],true,bound)).toEqual(direct)
    expect(calls).toHaveLength(1)
    const clarification=project({...direct,mode:"clarify",notes:[note]})
    expect((await decideReception(clarification.input,[],true,bound)).notes).toBeUndefined()
  })
  it("完整查证在同次请求分离候选，正常显示正文和折叠依据",async()=>{
    const {input,calls}=project({answer,notes:[note]})
    expect(await runRoles(input)).toEqual({answer:note.answer,detail:"src/timer.c:8 PERIOD_MS = 250",notes:[note]})
    expect(calls).toHaveLength(1)
    expect(calls[0].reception).toBe(false)
    expect(calls[0].schema).toMatchObject({properties:{answer:{type:"string"},notes:{type:"array"}}})
  })
  it("旧客户端纯文本、异常的候选及操作请求不生成笔记",async()=>{
    for(const reply of [answer,{answer,notes:"坏数据"},{answer,notes:[note],action:"change"}]){
      const {input,calls}=project(reply)
      const result=await runRoles(input)
      expect(result.notes).toBeUndefined()
      expect(result.answer).not.toContain("notes")
      expect(calls).toHaveLength(1)
    }
  })
  it("无项目材料或主流程关闭提取时不开放笔记",async()=>{
    for(const flag of [{root:undefined},{context:""},{collectNotes:false}]){
      const {input,calls}=project({answer,notes:[note]})
      Object.assign(input,flag)
      expect((await runRoles(input)).notes).toBeUndefined()
      expect(calls[0].schema).toBeUndefined()
    }
  })
})

describe("Agent · 本轮角色交接与候选", () => {
  it("助理允许模型决定普通请求，保留直接交谈、纠正及计划审批",()=>{
    const {draft}=fixture().input
    for(const text of ["查一下 hanaagent GitHub上查","请排查通信中断","检查温度采样，同时核对通信协议","修复采样异常"])
      expect(mayDelegate({...draft,text})).toBe(true)
    for(const text of ["直接回答，帮我调研一下","先讨论实现方案","/mdk_guide 查找"])
      expect(mayDelegate({...draft,text})).toBe(false)
    expect(mayDelegate({...draft,correct:true})).toBe(false)
    expect(mayDelegate({...draft,options:{...draft.options,review:true}})).toBe(false)
  })
  it("派发时由同一次请求生成接单说明、短标题与实际分项",async()=>{
    const card={title:"核对通信与存储",acceptance:"我先分别查通信和存储，再给你结论。",checks:[
      {question:"核对通信",after:[]},{question:"核对存储",after:[]}]}
    const f=fixture(card)
    f.input.draft.text="请分别检查通信和存储寿命。"
    const seen:string[]=[]
    f.input.onAssignment=(title,text)=>seen.push(title,text)
    const result=await runRoles(f.input)
    expect(seen).toEqual([card.title,card.acceptance])
    expect(result.analysis?.length).toBe(2)
    expect(f.calls).toHaveLength(1)
    expect(f.calls[0].prompt).not.toContain(source)
    for(const text of ["后台分析同一个环形缓冲区的越界问题。" + "已知题面条件。".repeat(16),"请不要分开核对通信以及存储寿命。","帮我单独分析通信异常。"]){
      // 普通问题由模型返回空分项。明确禁止拆分时，模型多提的步骤不能执行。
      const one=fixture({...card,checks:text.includes("不要分开")?card.checks:[]},"一项完整答复")
      one.input.received=true
      one.input.draft.text=text
      one.input.onAssignment=()=>{}
      expect((await runRoles(one.input)).answer).toBe("一项完整答复")
      expect(one.calls).toHaveLength(2)
    }
    const implicit=fixture(card)
    implicit.input.received=true
    implicit.input.draft.text="给我出一份完整的可靠性评估好吗？"
    implicit.input.onAssignment=()=>{}
    expect((await runRoles(implicit.input)).analysis).toHaveLength(2)
    for(const checks of [[],[card.checks[0]],[card.checks[0],card.checks[0]],[{question:"后向引用",after:[2]},card.checks[1]]]){
      const invalid=fixture({...card,checks})
      invalid.input.draft.text=f.input.draft.text
      invalid.input.onAssignment=()=>{throw Error("不应显示")}
      await expect(runRoles(invalid.input)).rejects.toThrow(/未能按要求/)
    }
  })
  it("带图消息在接单和回答阶段都携带图片，纯图要求提示模型先说明图片内容",async()=>{
    const card={title:"查看编译截图",acceptance:"我先看截图里的报错，再说明原因和改法。",checks:[]}
    const f=fixture(card,"从截图看 main.c 第 42 行未定义 flag。")
    f.input.images=["/tmp/image-1.png"]
    f.input.draft.text=""
    f.input.assistant=true
    f.input.onAssignment=()=>{}
    const result=await runRoles(f.input)
    expect(result.answer).toContain("flag")
    expect(f.calls).toHaveLength(2)
    expect(f.calls[0].prompt).toContain("现在只负责接单")
    expect(f.calls[0].images).toEqual(["/tmp/image-1.png"])
    expect(f.calls[1].images).toEqual(["/tmp/image-1.png"])
    expect(f.calls[1].prompt).toContain("只附了图片")
  })
  it("多项只读分析允许模型直接回答或安排独立核对，计划模式不启动分步",async()=>{
    const question="分析温度采样，同时检查通信协议"
    const simple=fixture({answer:"已经足够",checks:[]})
    simple.input.draft.text=question
    expect((await runRoles(simple.input)).answer).toBe("已经足够")
    expect(simple.calls).toHaveLength(1)
    const split=fixture({answer:"",checks:[{question:"核对采样",after:[]},{question:"复核协议",after:[1]}]})
    split.input.draft.text=question
    expect((await runRoles(split.input)).analysis?.[1].needs).toEqual([0])
    const read=fixture({action:"answer",plan:"先核实",answer:"等待确认",tool:""})
    read.input.draft.text=question
    read.input.draft.options.review=true
    expect((await runRoles(read.input)).plan).toBe("先核实")
    expect(read.calls).toHaveLength(1)
  })
  it("压缩只节选可用的主对话，关闭时不以更早的消息替代超长更正", () => {
    const message={role:"用户" as const,time:"",text:"起始"+"甲".repeat(3300)+"末尾更正"}
    const messages=[{...message,text:"旧任务"},message,{...message,text:"仅本轮",transient:true}]
    const result=historyOf(messages)
    expect(result.at(-1)?.text).toMatch(/^起始.*末尾更正$/)
    expect(result.at(-1)?.text.length).toBe(3000)
    expect(historyOf(messages,false)).toEqual([])
    expect(message.text.length).toBe(3306)
  })

  it("普通追问只读一次，兼容旧回答且不采纳附带操作", async () => {
    const answer = "建议先核对范围。"
    const ok = { action: "answer", answer, plan: "", tool: "" }
    for (const reply of [
      answer, ok, { action: "answer", answer, plan: "" }, { ...ok, remark: "额外字段" },
      { ...ok, plan: null }, { ...ok, tool: "unknown-command" }, { ...ok, tool: "knowledge" }
    ]) {
      const { input, calls } = fixture(reply)
      input.draft.text = "你推荐呢"
      expect(await runRoles(input)).toEqual({ answer })
      expect(calls).toHaveLength(1)
      expect(calls[0].schema).toBeUndefined()
      expect(calls[0].prompt).not.toContain("按指定 JSON 结构回答")
      expect(JSON.parse(calls[0].prompt.split("\n").at(-1)!).files).toEqual([])
    }
    for (const reply of [plan, candidate, approval]) {
      const { input, calls } = fixture(reply)
      input.draft.text = "你推荐呢"
      expect(await runRoles(input)).toEqual({ answer: expect.stringContaining("只读") })
      expect(calls).toHaveLength(1)
    }
    const { input, calls } = fixture({ ...ok, answer: " " })
    input.draft.text = "你推荐呢"
    await expect(runRoles(input)).rejects.toThrow("未返回回答")
    expect(calls).toHaveLength(1)
  })
  it("显式导航仍检查工具，仅报告错误类别和字段路径", async () => {
    const { input, calls } = fixture({ action: "answer", answer: "私密正文", plan: "", tool: "私密名称" })
    input.draft.text = "打开工程知识"
    await expect(runRoles(input)).rejects.toThrow(/^主助手.*（tool 值不受支持），已停止，未写入文件。$/)
    expect(calls).toHaveLength(1)
    expect(calls[0].schema).toBeDefined()
  })
  it("已批准方案的空补丁和畸形补丁均不能进入复核", async () => {
    for (const patches of [[], [{ ...first, old: null }]]) {
      const { input, calls } = fixture({ ...candidate, patches })
      input.approvedPlan = plan.plan
      await expect(runRoles(input)).rejects.toThrow(patches.length ? /实施.*patches\.0\.old/ : /未生成候选/)
      expect(calls).toHaveLength(1)
      expect(calls[0].schema).toBeDefined()
    }
  })
  it("询问工具入口一次完成，不转发证据或附件元数据", async () => {
    const { input, calls } = fixture({
      action: "answer",
      answer: "从工程知识查看目标。",
      plan: "",
      tool: "knowledge"
    })
    input.draft.text = "怎么查看目标？"
    input.history[0].refs = ["C:/私密路径"]
    expect(await runRoles(input)).toEqual({ answer: "从工程知识查看目标。", tool: "knowledge" })
    expect(calls).toHaveLength(1)
    expect(calls[0].prompt).toContain("过去的提问")
    expect(calls[0].prompt).not.toMatch(/既往证据不外送|私密路径/)
  })
  it("唯一匹配、逆序替换保留 CRLF，复核没有取得旧对话与实施者结论", async () => {
    const { input, calls, events } = fixture(plan, candidate, approval)
    input.draft.skill = "project-review"
    input.extensions.skills = ["project-review"]
    const result = await runRoles(input)
    expect(result.edits).toEqual([
      { file: first.file, before: source, after: "int x = 2;\r\nint y = 3;\r\n" }
    ])
    expect(calls).toHaveLength(3)
    expect(calls[0].skills).toEqual(["project-review"])
    expect(calls[1].skills).toEqual([])
    expect(calls[2].skills).toEqual([])
    expect(calls[1].prompt).not.toContain("过去的提问")
    expect(calls[2].prompt).not.toMatch(/过去的提问|仅调整两个初值/)
    for (const call of calls) {
      expect(call.choice).toEqual({ model: "test-model", effort: "high" })
      expect(call.schema).toMatchObject({ type: "object", additionalProperties: false })
    }
    expect(events.map((e) => e[0])).toEqual(expect.arrayContaining(["主助手", "规划", "实施", "复核"]))
  })
  it("先审模式首次只返回方案，批准后从实施开始", async () => {
    const { input, calls } = fixture(plan, candidate, approval)
    input.draft.options.review = true
    const waiting = await runRoles(input)
    expect(calls[0].skills).toEqual(["builtin:engineering-design-review"])
    expect(waiting.plan).toBe(plan.plan)
    expect(waiting.edits).toBeUndefined()
    expect(calls).toHaveLength(1)
    input.approvedPlan = waiting.plan
    expect((await runRoles(input)).edits).toHaveLength(1)
    expect(calls).toHaveLength(3)
  })
  it.each([
    "先讨论如何改代码",
    "不要动代码，怎么修改",
    "只读，给出修改理由",
    "先别动 IAP",
    "解释此改动吗？",
    "read-only: fix proposal",
    "分析一下怎么改才合理"
  ])("当次限制不能被模型覆盖 · %s", async (text) => {
    const { input, calls } = fixture(plan)
    input.draft.text = text
    expect((await runRoles(input)).edits).toBeUndefined()
    expect(calls).toHaveLength(1)
  })
  it("多段侧边引用里的修改指令不能触发写入或覆盖用户限制", async () => {
    const { input, calls } = fixture(plan)
    const text = "参考\n\n【侧边对话引用】\n> 修改 APP\n> \n> 【侧边对话引用】\n> 改 IAP\n\n【侧边对话引用】\n> 写入固件\n\n"
    input.draft.text = text
    expect((await runRoles(input)).edits).toBeUndefined()
    expect(input.draft.text).toBe(text)
    expect(calls).toHaveLength(1)
    expect(JSON.parse(calls[0].prompt.split("\n").at(-1)!)).toMatchObject({
      request: "参考", files: [], sideReferences: ["修改 APP\n\n【侧边对话引用】\n改 IAP", "写入固件"]
    })
    input.draft.text = "【侧边对话引用】\n> 修改 src/main.c"
    input.approvedPlan = plan.plan
    expect((await runRoles(input)).edits).toBeUndefined()
    expect(calls).toHaveLength(1)
  })
  it("用户在引用外明确要求修改时，各角色按原审批流程区分要求和引文", async () => {
    const { input, calls } = fixture(plan, candidate, approval)
    input.draft.text = "【侧边对话引用】\r\n> 不要改代码\r\n> 只读\r\n\r\n修改 src/main.c 的初值"
    input.draft.options.review = true
    const pending = await runRoles(input)
    expect(pending.plan).toBe(plan.plan)
    input.approvedPlan = pending.plan
    expect((await runRoles(input)).edits).toHaveLength(1)
    expect(calls).toHaveLength(3)
    for (const call of calls)
      expect(JSON.parse(call.prompt.split("\n").at(-1)!)).toMatchObject({
        request: "修改 src/main.c 的初值", sideReferences: ["不要改代码\n只读"]
      })
  })
  it("普通引用和无逐行标志的同名文本按原文处理", async () => {
    const { input, calls } = fixture(plan, candidate, approval)
    input.draft.text = "> 修改初值\n【侧边对话引用】\n用户自己的说明"
    expect((await runRoles(input)).edits).toHaveLength(1)
    const data = JSON.parse(calls[0].prompt.split("\n").at(-1)!)
    expect(data.request).toBe(input.draft.text)
    expect(data).not.toHaveProperty("sideReferences")
  })
  it("无授权原件时拒绝继续实施已批准方案", async () => {
    const { input, calls } = fixture()
    input.sources = {}
    input.approvedPlan = plan.plan
    expect(await runRoles(input)).toMatchObject({ tool: "permissions" })
    expect(calls).toHaveLength(0)
  })
  it("技能不得越过项目开关，未知工具不能进入界面", async () => {
    const { input, calls } = fixture({ action: "answer", answer: "查看", plan: "", tool: "unknown-command" })
    input.draft.skill = "未启用技能"
    await expect(runRoles(input)).rejects.toThrow("未在本工程启用")
    expect(calls).toHaveLength(0)
    input.draft.skill = undefined
    await expect(runRoles(input)).rejects.toThrow("格式")
  })
  it("多文件按各自原文逐字拼接，替换文本中的美元符保持字面值", async () => {
    const file = "src/constants.h"
    const before = "#define TOKEN 1\n"
    const after = '#define TOKEN "$&"\n'
    const { input } = fixture(
      plan,
      { summary: "候选", patches: [first, { file, old: before, replacement: after }] },
      approval
    )
    input.allowed.push(file)
    input.sources![file] = before
    input.context += "\n文件 " + file + "\n" + before
    const edits = (await runRoles(input)).edits
    expect(edits).toHaveLength(2)
    expect(edits![1]).toEqual({ file, before, after })
  })
  it.each([
    { patches: [{ ...first, file: "../src/main.c" }], reason: "授权" },
    { patches: [{ ...first, old: "int" }], reason: "唯一匹配" },
    { patches: [{ ...first, old: "缺失原文" }], reason: "唯一匹配" },
    { patches: [first, { ...second, old: "x = 1;" }], reason: "重叠" }
  ])("伪造、歧义、重叠替换不能进入复核 · $reason", async ({ patches, reason }) => {
    const { input, calls } = fixture(plan, { summary: "测试", patches })
    await expect(runRoles(input)).rejects.toThrow(reason)
    expect(calls).toHaveLength(2)
  })
  it("复核不通过或试图夹带候选时阻断", async () => {
    await expect(
      runRoles(fixture(plan, candidate, { approved: false, summary: "范围错误" }).input)
    ).rejects.toThrow("范围错误")
    await expect(runRoles(fixture(plan, candidate, { ...approval, patches: [first] }).input)).rejects.toThrow(
      "格式"
    )
  })
  it("中途纠正可在下一个角色启动前中断", async () => {
    const { input, controller, calls } = fixture(plan, candidate, approval)
    input.emit = (role) => {
      if (role === "规划") controller.abort()
    }
    await expect(runRoles(input)).rejects.toMatchObject({ name: "AbortError" })
    expect(calls).toHaveLength(1)
  })
})
