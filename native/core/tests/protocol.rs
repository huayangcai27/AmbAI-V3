//! 真正启动独立核心；只传递模拟工具名和临时文件，不调用驱动。
use serde_json::{Value, json};
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdout, Command, Stdio},
    sync::atomic::{AtomicUsize, Ordering},
};

struct Sandbox(PathBuf);
impl Sandbox {
    fn new() -> Self {
        static COUNT: AtomicUsize = AtomicUsize::new(0);
        let base = std::env::temp_dir().join(format!(
            "ambai-core-test-{}-{}-{}",
            std::process::id(),
            COUNT.fetch_add(1, Ordering::Relaxed),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&base).unwrap();
        Self(base)
    }
    fn client(&self, name: &str) -> Client {
        let mut c = Client::new(&self.0, name);
        assert_eq!(c.req("hello", json!({"protocol":1}))["protocol"], 1);
        c
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        if self.0.parent() == Some(std::env::temp_dir().as_path())
            && self
                .0
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("ambai-core-test-")
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

struct Client {
    child: Child,
    stdout: BufReader<ChildStdout>,
    seq: u32,
    events: Vec<Value>,
    backlog: Vec<Value>,
}
impl Drop for Client {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Client {
    fn new(base: &Path, name: &str) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_ambai-core"))
            .arg("--data-dir")
            .arg(base.join(name))
            .arg("--lock-dir")
            .arg(base.join("locks"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        Self {
            child,
            stdout,
            seq: 0,
            events: vec![],
            backlog: vec![],
        }
    }
    fn send(&mut self, method: &str, p: Value) -> String {
        self.seq += 1;
        let id = self.seq.to_string();
        let request = json!({"id":id,"method":method,"params":p});
        writeln!(self.child.stdin.as_mut().unwrap(), "{request}").unwrap();
        id
    }
    fn read(&mut self, id: &str) -> Value {
        loop {
            if let Some(i) = self.backlog.iter().position(|v| v["id"] == id) {
                return self.backlog.remove(i);
            }
            let mut line = String::new();
            assert_ne!(
                self.stdout.read_line(&mut line).unwrap(),
                0,
                "core disconnected"
            );
            let v: Value = serde_json::from_str(&line).unwrap();
            if v["event"] == "progress" {
                self.events.push(v)
            } else {
                self.backlog.push(v)
            }
        }
    }
    fn req(&mut self, method: &str, p: Value) -> Value {
        let id = self.send(method, p);
        let mut v = self.read(&id);
        assert!(v.get("error").is_none(), "{method}: {v}");
        v["result"].take()
    }
    fn reject(&mut self, method: &str, p: Value) -> String {
        let id = self.send(method, p);
        let v = self.read(&id);
        assert!(v["error"].is_string(), "{method} unexpected success {v}");
        v["error"].as_str().unwrap().into()
    }
    fn start(&mut self) {
        self.req("start", start("r1"));
    }
    fn detail(&mut self) -> Value {
        self.req("detail", json!({"taskId":"t"}))
    }
    fn prepare(&mut self, op: &str, resource: &str, mode: &str, hw: bool) {
        self.req("prepare", prepare(op, resource, mode, hw));
    }
    fn grant(&mut self, op: &str, erase: bool) -> Value {
        self.req(
            "grantCheck",
            extend(op, json!({"scope":"probe-A","erase":erase})),
        )
    }
    fn approve(&mut self, op: &str, confirmed: bool, reusable: bool) {
        self.req(
            "authorize",
            extend(
                op,
                json!({"scope":"probe-A","confirmed":confirmed,"reusable":reusable,"allowed":true}),
            ),
        );
        self.req("dispatch", extend(op, json!({"scope":"probe-A"})));
    }
    fn finish(&mut self, op: &str) {
        self.req(
            "returned",
            extend(op, json!({"result":{"summary":"driver returned"}})),
        );
        self.req(
            "finish",
            extend(op, json!({"status":"completed","result":{"evidence":op}})),
        );
    }
}
fn extend(op: &str, mut v: Value) -> Value {
    v["taskId"] = "t".into();
    v["runId"] = "r1".into();
    v["operationId"] = op.into();
    v
}
fn start(run: &str) -> Value {
    json!({"taskId":"t","runId":run,"project":"p","target":"mcu","goal":"验证","checked":true,"snapshot":{"stamp":"v0"}})
}
fn prepare(op: &str, resource: &str, mode: &str, hw: bool) -> Value {
    extend(
        op,
        json!({"tool":"fake_tool","hardware":hw,"resources":[{"key":resource,"mode":mode}],"timeoutMs":1000}),
    )
}

#[test]
fn protocol_validation_scope_and_sequencing() {
    let env = Sandbox::new();
    let mut c = Client::new(&env.0, "one");
    c.reject("hello", json!({"protocol":2}));
    c.reject("start", start("r1"));
    c.req("hello", json!({"protocol":1}));
    c.start();
    c.reject("start", start("r1"));
    assert_eq!(c.req("list", json!({"project":"other"})), json!([]));
    let id = extend("op", json!({}));
    c.reject(
        "prepare",
        extend("bad", json!({"tool":"x","resources":[],"hardware":true})),
    );
    c.req(
        "prepare",
        extend("op", json!({"tool":"attachment","resources":[]})),
    );
    c.reject("dispatch", id.clone());
    c.reject("prepare", prepare("op", "x", "write", false));
    c.req("authorize", extend("op", json!({"allowed":true})));
    c.req("dispatch", id.clone());
    c.reject("dispatch", id);
    c.reject("finish", extend("op", json!({"status":"completed"})));
    c.finish("op");
    c.req(
        "checkpoint",
        json!({"taskId":"t","runId":"r1","state":{"ref":"x"},"snapshot":{"stamp":"v1"}}),
    );
    c.req("control", json!({"taskId":"t","action":"complete"}));
    assert_eq!(
        c.detail()["operations"][0]["history"]
            .as_array()
            .unwrap()
            .len(),
        7
    );
    assert_eq!(c.detail()["operations"][0]["result"]["evidence"], "op");
    let mut wrong = start("r2");
    wrong["target"] = "other".into();
    c.reject("start", wrong);
    let mut unchecked = start("r2");
    unchecked["checked"] = false.into();
    c.reject("start", unchecked);
    c.req("start", start("r2"));
    assert_eq!(c.detail()["runs"][0]["state"]["ref"], "x");
    c.reject(
        "control",
        json!({"taskId":"t","runId":"r1","action":"fail"}),
    );
    c.reject("prepare", prepare("new", "k", "read", false));
}

#[test]
fn task_grant_single_erase_and_revoke() {
    let env = Sandbox::new();
    let mut c = env.client("a");
    c.start();
    c.prepare("flash", "probe:1", "write", true);
    assert_eq!(c.grant("flash", false), false);
    c.reject(
        "authorize",
        extend("flash", json!({"scope":"probe-A","allowed":true})),
    );
    c.approve("flash", true, true);
    c.finish("flash");
    c.prepare("flash2", "probe:1", "write", true);
    assert_eq!(c.grant("flash2", false), true);
    c.approve("flash2", false, false);
    c.finish("flash2");
    c.prepare("erase", "probe:1", "write", true);
    assert_eq!(c.grant("erase", true), false);
    c.reject(
        "authorize",
        extend("erase", json!({"scope":"probe-A","allowed":true})),
    );
    c.approve("erase", true, true);
    c.finish("erase");
    c.prepare("again", "probe:1", "write", true);
    assert_eq!(c.grant("again", true), false);
    c.req("finish", extend("again", json!({"status":"cancelled"})));
    c.prepare("x", "probe:1", "write", true);
    c.grant("x", false);
    c.req(
        "authorize",
        extend(
            "x",
            json!({"scope":"probe-A","allowed":true,"confirmed":true,"reusable":true}),
        ),
    );
    c.reject("dispatch", extend("x", json!({"scope":"probe-B"})));
    c.req(
        "control",
        json!({"taskId":"t","action":"revoke","reason":"用户撤销"}),
    );
    c.reject("dispatch", extend("x", json!({"scope":"probe-A"})));
    assert!(
        c.detail()["grants"]
            .as_array()
            .unwrap()
            .iter()
            .all(|g| g["revokedAt"].is_number())
    );
}

#[test]
fn crash_after_flash_quarantines_other_process_until_reconciled() {
    let env = Sandbox::new();
    let mut a = env.client("a");
    let mut b = env.client("b");
    a.start();
    b.start();
    a.prepare("flash", "probe:1", "write", true);
    a.grant("flash", false);
    a.approve("flash", true, true);
    drop(a);
    let mut blocked = prepare("other", "PROBE:1", "write", true);
    blocked["timeoutMs"] = 20.into();
    assert!(b.reject("prepare", blocked.clone()).contains("待核对"));
    let mut recovered = env.client("a");
    let t = recovered.detail();
    assert_eq!(t["status"], "interrupted");
    assert_eq!(t["operations"][0]["phase"], "unknown");
    assert!(t["grants"][0]["revokedAt"].is_number());
    recovered.reject("start", start("r2"));
    recovered.reject(
        "control",
        json!({"taskId":"t","action":"reconcile","operationId":"flash","checked":true}),
    );
    blocked["operationId"] = "still".into();
    b.reject("prepare", blocked);
    recovered.req("control",json!({"taskId":"t","action":"reconcile","operationId":"flash","reason":"模拟驱动已结束","checked":true}));
    recovered.req("start", start("r2"));
    b.prepare("now", "probe:1", "write", true);
    assert_eq!(b.grant("now", false), false);
}

#[test]
fn concurrent_readers_hardlink_writer_wait_cancel_and_release() {
    let env = Sandbox::new();
    let original = env.0.join("a.c");
    let alias = env.0.join("duplicate.c");
    fs::write(&original, b"first").unwrap();
    fs::hard_link(&original, &alias).unwrap();
    let mut a = env.client("a");
    a.start();
    let mut b = env.client("b");
    b.start();
    let mut c = env.client("c");
    c.start();
    a.prepare("read", original.to_str().unwrap(), "read", false);
    b.prepare("read", alias.to_str().unwrap(), "read", false);
    let waiting = c.send(
        "prepare",
        prepare("write", alias.to_str().unwrap(), "write", false),
    );
    assert_eq!(c.req("ping", json!({}))["waiting"], 1);
    assert!(
        c.events
            .iter()
            .any(|e| e["owner"].as_str().is_some_and(|s| s.contains("PID")))
    );
    assert_eq!(c.req("cancel", json!({"id":waiting})), true);
    assert!(c.read(&waiting)["error"].is_string());
    drop(b);
    let mut blocked = prepare("write2", alias.to_str().unwrap(), "write", false);
    blocked["timeoutMs"] = 0.into();
    c.reject("prepare", blocked);
    let id = c.send(
        "prepare",
        prepare("write3", alias.to_str().unwrap(), "write", false),
    );
    assert_eq!(c.req("ping", json!({}))["waiting"], 1);
    a.req("finish", extend("read", json!({"status":"cancelled"})));
    assert!(c.read(&id)["result"].is_object());
    fs::rename(&alias, env.0.join("old.c")).unwrap();
    fs::write(&alias, b"new").unwrap();
    c.req("authorize", extend("write3", json!({"allowed":true})));
    c.reject("dispatch", extend("write3", json!({})));
}

#[test]
fn correction_stops_future_work_but_keeps_inflight_command_exclusive() {
    let env = Sandbox::new();
    let mut a = env.client("a");
    a.start();
    let mut b = env.client("b");
    b.start();
    a.prepare("build", "build:1", "write", false);
    a.approve("build", false, false);
    a.prepare("next", "write:1", "write", false);
    a.req(
        "control",
        json!({"taskId":"t","action":"correct","reason":"先核对源码"}),
    );
    a.reject("prepare", prepare("blocked", "x", "read", false));
    a.reject("start", start("r2"));
    assert_eq!(a.detail()["operations"][1]["phase"], "cancelled");
    b.prepare("freed", "write:1", "write", false);
    let mut req = prepare("pending", "build:1", "write", false);
    req["timeoutMs"] = 20.into();
    b.reject("prepare", req);
    a.finish("build");
    assert_eq!(a.detail()["reason"], "先核对源码");
    b.prepare("retry", "build:1", "write", false);
    a.req("start", start("r2"));
    assert_eq!(a.detail()["runs"][0]["status"], "corrected");
}

#[test]
fn interrupted_edits_and_unverified_build_require_review() {
    for tool in ["edit", "build"] {
        let env = Sandbox::new();
        let mut c = env.client("a");
        c.start();
        c.req(
            "checkpoint",
            json!({"taskId":"t","runId":"r1","state":{"ref":"saved"}}),
        );
        c.prepare(tool, "file-group:1", "write", false);
        c.approve(tool, false, false);
        if tool == "build" {
            c.req(
                "returned",
                extend(tool, json!({"result":{"summary":"待核对产物"}})),
            );
        }
        drop(c);
        let mut after = env.client("a");
        let t = after.detail();
        assert_eq!(t["operations"][0]["phase"], "unknown");
        assert_eq!(t["state"]["ref"], "saved");
        after.reject("start", start("r2"));
    }
}

#[test]
fn read_only_plan_does_not_quarantine_and_pause_is_authoritative() {
    let env = Sandbox::new();
    let mut c = env.client("a");
    c.start();
    c.req(
        "prepare",
        extend("plan", json!({"tool":"agent.plan","resources":[]})),
    );
    c.approve("plan", false, false);
    c.req(
        "finish",
        extend("plan", json!({"status":"unknown","reason":"模拟模型断开"})),
    );
    assert_eq!(c.detail()["operations"][0]["phase"], "cancelled");
    c.prepare("view", "read:1", "read", false);
    c.approve("view", false, false);
    c.req("control", json!({"taskId":"t","action":"pause"}));
    c.reject("prepare", prepare("after_pause", "idle", "read", false));
    drop(c);
    let mut restart = env.client("a");
    assert_eq!(restart.detail()["status"], "paused");
    assert_eq!(restart.detail()["operations"][1]["phase"], "cancelled");
    restart.req("start", start("r2"));
}

#[test]
fn portable_move_rebuilds_unknown_barrier_in_new_lock_directory() {
    let env = Sandbox::new();
    let mut c = env.client("a");
    c.start();
    c.prepare("flash", "probe:1", "write", true);
    c.grant("flash", false);
    c.approve("flash", true, true);
    c.req(
        "finish",
        extend("flash", json!({"status":"unknown","reason":"驱动未应答"})),
    );
    c.req(
        "control",
        json!({"taskId":"t","action":"fail","reason":"模拟失败"}),
    );
    assert_eq!(c.detail()["reason"], "驱动未应答");
    drop(c);
    let moved = Sandbox::new();
    fs::rename(env.0.join("a"), moved.0.join("移动后的绿色版")).unwrap();
    let mut after = moved.client("移动后的绿色版");
    assert_eq!(after.detail()["operations"][0]["phase"], "unknown");
    let mut another = moved.client("another");
    another.start();
    let mut req = prepare("flash2", "probe:1", "write", true);
    req["timeoutMs"] = 0.into();
    another.reject("prepare", req);
}

#[test]
fn invalid_task_journal_or_duplicate_writer_fails_closed() {
    let env = Sandbox::new();
    let mut c = env.client("a");
    c.start();
    let expect_failure = || {
        let output = Command::new(env!("CARGO_BIN_EXE_ambai-core"))
            .arg("--data-dir")
            .arg(env.0.join("a"))
            .arg("--lock-dir")
            .arg(env.0.join("locks"))
            .output()
            .unwrap();
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
    };
    expect_failure();
    c.prepare("building", "bin", "write", false);
    c.approve("building", false, false);
    drop(c);
    let file = fs::read_dir(env.0.join("a/tasks-v1"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let mut record: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    record["operations"][0]["phase"] = "completed".into();
    fs::write(file, serde_json::to_vec(&record).unwrap()).unwrap();
    expect_failure();
}

#[test]
fn takeover_with_inflight_command_cannot_resume_or_repeat_before_driver_return() {
    let env = Sandbox::new();
    let mut c = env.client("a");
    c.start();
    c.prepare("flash", "probe:1", "write", true);
    c.grant("flash", false);
    c.approve("flash", true, true);
    c.req("control", json!({"taskId":"t","action":"takeover"}));
    assert_eq!(c.detail()["operations"][0]["phase"], "dispatched");
    c.reject("start", start("r2"));
    c.req("finish", extend("flash", json!({"status":"cancelled"})));
    assert_eq!(c.detail()["operations"][0]["phase"], "unknown");
    assert_eq!(c.detail()["status"], "takeover");
    c.reject("start", start("r2"));
}
