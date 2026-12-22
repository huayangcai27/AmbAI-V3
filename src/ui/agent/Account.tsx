import { useLayoutEffect, useRef, useState, type FormEvent, type SyntheticEvent } from "react"
import type { Account, AccountAction } from "../../shared/account"
import { ThemeGallery } from "./SettingsControls"
import {setPersonal} from "./personal"
import { chooseProject,openSettings,company, openAccount, useAgent } from "./session"
import "./account.css"

type Step = "welcome" | "login" | "external" | "verify"
const titles = {
  welcome: "与 AmbAI 一起开发",
  login: "内网账号登录",
  external: "外网自定义API登录",
  verify: "二次验证"
}

export function accountName(account: Account) {
  return account.external && account.baseUrl ? new URL(account.baseUrl).host : account.name
}

export function AccountLabel() {
  const account = useAgent((s) => s.catalog?.account)
  const retry = useAgent((s) => s.catalog?.retryLogin)
  if (!account)
    return (
      <>
        <span>AmbAI</span>
        <small>{retry ? "重新连接" : "登录"}</small>
      </>
    )
  const name = accountName(account)
  return (
    <>
      <span title={name}>{name}</span>
      <small title={account.external ? account.baseUrl : "剩余额度"}>
        {account.external ? "自定义 API" : account.quota}
      </small>
    </>
  )
}

// 本地点阵装饰，不从外部加载地图或字体。
function Backdrop() {
  return (
    <svg className="aa-map" viewBox="0 0 920 640" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <pattern id="aa-grid" width="6" height="6" patternUnits="userSpaceOnUse">
          <circle cx="3" cy="3" r="1.1" fill="#373c3b" />
        </pattern>
      </defs>
      <g fill="url(#aa-grid)" transform="translate(66 -48) scale(1.06)">
        <path
          d="M-41 80 12 45 63 50 76 31 119 38 139 15 184 26 182 45 222 55 207 80 164 77 188 108 199 146 221 132 234 87 258 98 282 141 241 169 220 172 212 202 191 212 179 236 187 266 169 257 158 234 127 238 136 266 172 263 174 291 202 314 222 316 227 336 190 322 169 291 157 280 100 261 85 229 71 225 75 246 46 190 53 161 62 130 44 101 11 98 -21 123Z
      M214 12 257 0 321 4 344 34 298 61 273 144 244 108 266 76 226 58Z
      M204 320 230 304 261 314 277 334 308 344 324 367 368 383 354 425 336 438 328 466 288 485 279 515 265 522 257 555 234 582 245 605 218 592 219 552 235 484 228 457 207 433 190 386 201 354 193 341Z"
        />
        <path
          d="M383 82 411 77 400 93 379 98Z M398 154 412 129 419 160 411 172 391 170Z M437 116 456 79 501 52 516 58 508 82 482 126 463 118 455 144 478 140 506 102 537 73 521 67 550 45 594 58 626 38 671 45 660 26 732 10 778 30 810 19 903 45 964 87 922 129 897 124 865 93 823 129 829 163 799 180 808 206 785 198 786 232 763 256 736 279 756 314 734 336 708 302 710 343 743 381 718 371 684 302 659 287 624 340 604 309 601 280 564 249 563 270 549 268 569 288 528 314 508 278 490 241 464 224 490 222 503 206 490 191 453 209 466 229 441 214 430 195 417 193 405 215 382 220 379 195 404 192 391 177 429 153 442 142Z
      M419 236 455 252 493 247 528 318 563 308 550 341 518 378 511 409 499 424 483 462 460 500 427 500 408 456 400 424 386 398 387 358 376 346 349 346 315 321 319 274 356 237 392 229Z
      M536 418 553 392 547 433 531 449Z M826 235 845 186 852 218 826 257 810 260Z M787 313 801 315 809 357 794 337Z M746 380 770 346 791 375 779 395Z M702 371 728 393 762 407 742 413 718 400Z M785 438 825 414 848 430 868 399 882 432 902 442 923 492 890 545 852 535 839 492 796 514 748 525 747 473Z"
        />
      </g>
    </svg>
  )
}

export function AccountDialog() {
  const account = useAgent((s) => s.catalog?.account)
  const retry = useAgent((s) => s.catalog?.retryLogin)
  const notice = useAgent((s) => s.catalog?.loginNotice)
  const welcome=useAgent(s=>s.welcome)
  const intent = useAgent((s) => s.accountOpen)
  const inSettings = useAgent((s) => !!s.settings)
  const dialog = useRef<HTMLDialogElement>(null)
  const [step, show] = useState<Step>("welcome")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [exit, confirmExit] = useState<"switch" | "logout" | "">(typeof intent === "string" ? intent : "")
  const page = exit || (account ? "profile" : step)
  const title = account ? "账号管理" : titles[step]
  const close = () => {
    openAccount(false)
    if(welcome){localStorage.setItem("next.localFirst","1");openSettings("paths")}
  }
  const returnLabel = inSettings ? "返回设置" : "返回工作台"
  function cancel() {
    if (busy) return
    if (exit && intent === true) {
      confirmExit("")
      setError("")
    } else close()
  }
  function handleCancel(event: SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault()
    cancel()
  }
  function navigate(next: Step) {
    setError("")
    show(next)
  }

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useLayoutEffect(() => {
    const node = dialog.current!
    node.scrollTop = 0
    node.querySelector<HTMLElement>("input, h2[tabindex]")?.focus()
  }, [page])

  async function run(request: AccountAction, switching = false) {
    if (busy) return
    setBusy(true)
    setError("")
    try {
      const result = await company(request)
      if (request.action === "logout") {
        if (switching) {
          openAccount(true)
          confirmExit("")
          navigate("welcome")
        } else close()
      } else if (result === "2fa") navigate("verify")
      else if (request.action !== "refresh" && result?.models.length && !result.warning) close()
    } catch (e) {
      setError(e instanceof Error ? e.message : "账号操作失败，请重试。")
    } finally {
      setBusy(false)
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const read = (key: string) => (form.elements.namedItem(key) as HTMLInputElement).value
    const request: AccountAction =
      step === "external"
        ? {
            action: "external",
            baseUrl: read("baseUrl").trim(),
            apiKey: read("apiKey").trim(),
            model: read("model").trim() || undefined
          }
        : step === "verify"
          ? { action: "verify", code: read("code").trim() }
          : { action: "login", username: read("username").trim(), password: read("password") }
    // 凭据不进入组件状态或任务草稿，提交后立即清空敏感输入。
    const secret = form.querySelector<HTMLInputElement>("[data-secret]")
    if (secret) secret.value = ""
    void run(request)
  }

  if (exit)
    return (
      <dialog
        ref={dialog}
        className="aa-dialog aa-confirm"
        data-account="confirm"
        aria-labelledby="aa-title"
        onCancel={handleCancel}
      >
        <div className="aa-stack">
          <h2 id="aa-title" tabIndex={-1}>{exit === "switch" ? "切换模型服务？" : "退出登录？"}</h2>
          <p>
            {exit === "switch"
              ? "将先退出当前账号并清除已保存的登录，再选择新的模型服务。切换至外网后，发送前请核对历史对话和附件。"
              : "将清除本机保存的登录，重启后不会自动登录。"}
          </p>
          <p>项目、任务、草稿和资料授权都会保留。</p>
          {error && <p role="alert">{error}</p>}
          <div className="aa-actions">
            <button data-account="cancel" onClick={cancel} disabled={busy}>
              取消
            </button>
            <button
              className="aa-primary"
              data-account={"confirm-" + exit}
              onClick={() => void run({ action: "logout" }, exit === "switch")}
              disabled={busy}
            >
              {busy ? "处理中…" : exit === "switch" ? "退出并切换" : "退出登录"}
            </button>
          </div>
        </div>
      </dialog>
    )

  return (
    <dialog
      ref={dialog}
      className="aa-dialog"
      data-account={account ? "profile" : step === "welcome" ? "welcome" : "entry"}
      aria-labelledby="aa-title"
      onCancel={handleCancel}
    >
      <Backdrop />
      <div className="aa-stack">
        <div className="aa-logo">
          <svg viewBox="0 0 32 32" width="60" height="60" aria-hidden="true">
            <path d="M4 24 14 6h5L9 24Z" fill="#1c2523" />
            <path d="m15 21 6-11 7 14h-5l-2-5-1 2Z" fill="#287c65" />
          </svg>
        </div>
        <h2 id="aa-title" tabIndex={page === "welcome" || account ? -1 : undefined}>
          {title}
        </h2>
        {notice && <p role="alert">{notice}</p>}
        {retry ? (
          <>
            <button
              className="aa-primary"
              data-account="retry"
              disabled={busy}
              onClick={() => void run({ action: "refresh" })}
            >
              {busy ? "正在连接…" : "重新连接"}
            </button>
            <button data-account="logout" disabled={busy} onClick={() => confirmExit("logout")}>
              退出登录
            </button>
            <button disabled={busy} onClick={close}>
              {returnLabel}
            </button>
            {error && <p role="alert">{error}</p>}
          </>
        ) : account ? (
          <>
            <div className="aa-identity">
              <strong>{accountName(account)}</strong>
              <span>{account.external ? "自定义 API" : "剩余额度 " + account.quota}</span>
            </div>
            {account.external ? (
              <p className="aa-url">{account.baseUrl}</p>
            ) : account.tokens.length ? (
              <label>
                模型令牌
                <select
                  aria-label="模型令牌"
                  disabled={busy}
                  value={account.tokenId ?? ""}
                  onChange={(e) => void run({ action: "refresh", tokenId: Number(e.target.value) })}
                >
                  <option disabled value="">
                    请选择已有令牌
                  </option>
                  {account.tokens.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>暂无可用令牌，请在内网网关中配置后刷新。</p>
            )}
            <div className="aa-row">
              <span>可用模型 · {account.models.length}</span>
              <button disabled={busy} data-account="refresh" onClick={() => void run({ action: "refresh" })}>
                {busy ? "处理中…" : "刷新"}
              </button>
            </div>
            {(error || account.warning) && <p role="alert">{error || account.warning}</p>}
            <button className="aa-primary" data-account="done" disabled={busy} onClick={close}>
              {returnLabel}
            </button>
            <div className="aa-actions">
              <button
                disabled={busy}
                data-account="switch"
                onClick={() => confirmExit("switch")}
              >
                切换账号
              </button>
              <button disabled={busy} data-account="logout" onClick={() => confirmExit("logout")}>
                退出登录
              </button>
            </div>
          </>
        ) : step === "welcome" ? (
          <>
            {welcome&&<><small>先选喜欢的主题。登录后自动检查开发环境，也可以稍后配置。</small><ThemeGallery/></>}
            {error && <p role="alert">{error}</p>}
            <button
              type="button"
              className="aa-primary"
              data-account="login"
              onClick={() => navigate("login")}
            >
              <svg
                width="19"
                height="19"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                aria-hidden="true"
              >
                <circle cx="10" cy="6" r="3.5" />
                <path d="M3 18v-1a7 5 0 0 1 14 0v1" />
              </svg>
              内网账号登录
            </button>
            <button
              type="button"
              className="aa-secondary"
              data-account="external"
              onClick={() => navigate("external")}
            >
              <svg
                width="19"
                height="19"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.35"
                aria-hidden="true"
              >
                <circle cx="10" cy="10" r="8" />
                <ellipse cx="10" cy="10" rx="3.6" ry="8" />
                <path d="M2 10h16" />
              </svg>
              外网自定义API登录
            </button>
            <small>查看工程和使用 IDE 无需登录。向助理提问时再选择模型服务。</small>
            {welcome&&<div className="gs-start"><button onClick={close}>先检查开发环境</button><button onClick={()=>{localStorage.setItem("next.localFirst","1");setPersonal({guide:"精简引导"},"已跳过引导");openAccount(false)}}>熟练用户跳过</button></div>}
            <button data-account="skip" onClick={()=>{close();if(welcome){localStorage.setItem("next.localFirst","1");chooseProject()}}}>
              {welcome?"先打开本地工程":"返回工作台"}
            </button>
          </>
        ) : (
          <form key={step} data-account="form" onSubmit={submit} autoComplete="off">
            {step === "external" ? (
              <>
                <label>
                  接口地址
                  <input
                    type="url"
                    name="baseUrl"
                    placeholder="https://api.openai.com/v1"
                    required
                    spellCheck={false}
                  />
                </label>
                <label>
                  API Key
                  <input
                    name="apiKey"
                    type="password"
                    autoComplete="new-password"
                    data-secret
                    required
                    placeholder="输入服务商提供的密钥"
                  />
                </label>
                <label>
                  模型名称
                  <input name="model" spellCheck={false} placeholder="可选，服务不提供模型列表时填写" />
                </label>
                <p>请核对 HTTPS 地址。密钥和请求内容会发送到该服务。</p>
              </>
            ) : (
              <>
                {step === "login" ? (
                  <>
                    <label>
                      用户名
                      <input name="username" placeholder="输入内网账号" required spellCheck={false} />
                    </label>
                    <label>
                      密码
                      <input
                        type="password"
                        name="password"
                        autoComplete="new-password"
                        data-secret
                        required
                        placeholder="输入密码"
                      />
                    </label>
                  </>
                ) : (
                  <label>
                    验证码
                    <input
                      name="code"
                      data-secret
                      required
                      autoComplete="one-time-code"
                      placeholder="输入动态验证码或恢复码"
                    />
                  </label>
                )}
                <p>办公室模型网关　http://192.168.46.26:3000/</p>
                <p className="aa-warning">HTTP 明文传输账号凭据和请求内容，请仅在可信内网使用。</p>
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <button type="submit" className="aa-primary" data-account="submit" disabled={busy}>
              {busy ? "正在验证…" : step === "verify" ? "验证" : "登录"}
            </button>
            <button
              type="button"
              data-account="back"
              onClick={() => navigate(step === "verify" ? "login" : "welcome")}
              disabled={busy}
            >
              返回
            </button>
          </form>
        )}
      </div>
    </dialog>
  )
}
