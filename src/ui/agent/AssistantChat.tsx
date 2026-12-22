import { Glyph } from "./ComposerIcon"
import { useAgent } from "./session"
import { StudioAvatar, useSkin } from "./Studio"
import "./assistant-chat.css"

type Scope = { project?: string }

export function AssistantIdentity({ project }: Scope) {
  const name = useAgent(s => s.assistantName)
  const skin = useSkin(s => s.skin)
  return <div className="ab-identity">
    <span className="ab-portrait">
      <StudioAvatar skin={skin} size={29}/>
      {project && <Glyph icon="folder" size={14}/>}
    </span>
    <div>
      <b title={name}>{project && "项目专属 · "}{name}</b>
      <small title={project}>{project && <Glyph icon="folder" size={12}/>}{project || "跟进你的所有任务"}</small>
    </div>
  </div>
}

export function AssistantWelcome({ project }: Scope) {
  const name = useAgent(s => s.assistantName)
  return <div className="ab-welcome">
    <div>
      <p>你好，我是{name}，{project ? "这个项目由我来跟进。" : "我会在这里跟进你交给我的任务。"}</p>
      <p>{project ? "可以让我读代码、排查问题，也可以一起讨论新功能。"
        : "查资料、整理文档、比较方案，都可以交给我。任务完成后，我会把结果发回这里。"}</p>
      <p>{project ? "这个项目里，你想先解决什么问题？" : "今天想先做什么？"}</p>
    </div>
  </div>
}
