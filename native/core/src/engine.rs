use crate::{
    leases::{self, Registry},
    model::{Grant, Operation, Task, field, flag, text},
    store::{Fallible, Store, now},
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    io,
    path::Path,
    time::{Duration, Instant},
};

struct Pending {
    id: String,
    task: String,
    index: usize,
    deadline: Instant,
    keys: BTreeMap<String, bool>,
}
pub struct Engine {
    ready: bool,
    store: Store,
    registry: Registry,
    tasks: BTreeMap<String, Task>,
    queue: Vec<Pending>,
    output: Vec<Value>,
}
fn save(store: &Store, t: &mut Task) {
    t.updated_at = now();
    if let Some(last) = t.runs.last_mut() {
        last.status = t.status.clone();
        last.reason = t.reason.clone();
    }
    store.save(t);
}
fn run(t: &Task, p: &Value) -> Fallible<()> {
    if field(p, "runId")? != t.run_id {
        return Err("旧执行轮次不能操控当前任务".into());
    }
    Ok(())
}
fn reply(id: &str, r: Fallible<Value>) -> Value {
    match r {
        Ok(v) => json!({"id":id,"result":v}),
        Err(e) => json!({"id":id,"error":e}),
    }
}
fn cancel_op(op: &mut Operation, why: &str) {
    op.owner.clear();
    op.mark("cancelled");
    op.reason = why.into();
}

impl Engine {
    pub fn open(data: &Path, locks: &Path) -> io::Result<Self> {
        let (store, mut tasks) = Store::open(data)?;
        let registry = Registry::open(locks, &store.id)?;
        for task in tasks.values_mut() {
            let mut changed = task.grants.iter().any(|g| g.revoked_at.is_none());
            let mut unknown = false;
            for op in &mut task.operations {
                if op.issued() && op.sensitive() {
                    op.mark("unknown");
                    op.reason = "核心中断，命令已发出，结果未核实，禁止重放".into();
                    unknown = true;
                    changed = true;
                } else if op.pending() || op.issued() {
                    cancel_op(op, "核心中断，未派发或只读操作已停止");
                    changed = true;
                }
            }
            if task.status == "running" || unknown {
                task.status = "interrupted".into();
                task.reason = if unknown {
                    "上次命令结果待核对，禁止自动重试"
                } else {
                    "核心意外退出，请重新核对现场"
                }
                .into();
                changed = true;
            }
            if changed {
                task.revoke("核心进程已重启");
                save(&store, task)
            }
        }
        let unknown = tasks
            .values()
            .flat_map(|t| t.operations.iter())
            .filter(|o| o.phase == "unknown")
            .collect();
        registry.recover(
            |tid, oid| {
                tasks
                    .get(tid)?
                    .operations
                    .iter()
                    .find(|o| o.operation_id == oid)
                    .map(|o| o.phase == "unknown")
            },
            unknown,
        )?;
        Ok(Self {
            ready: false,
            store,
            registry,
            tasks,
            queue: vec![],
            output: vec![],
        })
    }
    pub fn receive(&mut self, v: Value) {
        let id = text(&v, "id");
        if id.is_empty() || self.queue.iter().any(|p| p.id == id) {
            self.output
                .push(reply(&id, Err("请求 ID 缺失或重复".into())));
            return;
        }
        let result = self.execute(&id, &text(&v, "method"), &v["params"]);
        if !matches!(result, Ok(None)) {
            self.output.push(reply(&id, result.map(Option::unwrap)))
        }
    }
    pub fn waiting(&self) -> bool {
        !self.queue.is_empty()
    }
    pub fn flush(&mut self) -> Vec<Value> {
        self.schedule();
        std::mem::take(&mut self.output)
    }
    fn execute(&mut self, id: &str, method: &str, p: &Value) -> Fallible<Option<Value>> {
        if method == "hello" {
            self.ready = p["protocol"] == 1;
            if !self.ready {
                return Err("核心协议不兼容，要求 protocol 1".into());
            }
            return Ok(Some(json!({"protocol":1,"pid":std::process::id()})));
        }
        if !self.ready {
            return Err("核心未完成协议握手".into());
        }
        let result = match method {
            "ping" => json!({"protocol":1,"pid":std::process::id(),"waiting":self.queue.len()}),
            "list" => {
                let mut tasks = self
                    .tasks
                    .values()
                    .filter(|t| {
                        p.get("project").is_none_or(|x| x == &t.project)
                            && p.get("target").is_none_or(|x| x == &t.target)
                    })
                    .collect::<Vec<_>>();
                tasks.sort_by_key(|t| std::cmp::Reverse(t.updated_at));
                Value::Array(tasks.iter().map(|t| t.view(false)).collect())
            }
            "detail" => self
                .tasks
                .get(field(p, "taskId")?)
                .ok_or("未找到该任务")?
                .view(true),
            "start" => {
                let tid = field(p, "taskId")?;
                let rid = field(p, "runId")?;
                if self
                    .tasks
                    .values()
                    .any(|t| t.runs.iter().any(|r| r.run_id == rid))
                {
                    return Err("执行编号已使用，不能重复恢复".into());
                }
                if let Some(t) = self.tasks.get_mut(tid) {
                    t.resume(p)?;
                    save(&self.store, t);
                    t.view(true)
                } else {
                    let mut t = Task::new(tid, p)?;
                    t.resume(p)?;
                    save(&self.store, &mut t);
                    let v = t.view(true);
                    self.tasks.insert(tid.into(), t);
                    v
                }
            }
            "checkpoint" => {
                let t = self
                    .tasks
                    .get_mut(field(p, "taskId")?)
                    .ok_or("未找到任务")?;
                run(t, p)?;
                if let Some(v) = p.get("state") {
                    t.state = v.clone()
                }
                if let Some(v) = p.get("snapshot") {
                    t.snapshot = v.clone()
                }
                save(&self.store, t);
                json!(true)
            }
            "control" => self.control(p)?,
            "prepare" => {
                self.prepare(id, p)?;
                return Ok(None);
            }
            "cancel" => {
                let key = field(p, "id")?;
                if let Some(req) = self.queue.iter().find(|it| it.id == key) {
                    let t = self.tasks.get_mut(&req.task).unwrap();
                    cancel_op(&mut t.operations[req.index], "用户已取消资源申请");
                    save(&self.store, t);
                    json!(true)
                } else {
                    json!(false)
                }
            }
            "grantCheck" | "authorize" | "dispatch" | "returned" | "finish" => {
                self.step(method, p)?
            }
            _ => return Err("未知核心请求".into()),
        };
        Ok(Some(result))
    }
    fn prepare(&mut self, id: &str, p: &Value) -> Fallible<()> {
        let op = Operation::create(p)?;
        if self.tasks.values().any(|t| {
            t.operations
                .iter()
                .any(|o| o.operation_id == op.operation_id)
        }) {
            return Err("操作编号已使用，禁止重放".into());
        }
        let keys = leases::keys(&op.resources)?;
        let t = self.tasks.get_mut(&op.task_id).ok_or("未找到该任务")?;
        run(t, p)?;
        t.running()?;
        let ms = match p.get("timeoutMs") {
            None => 30000,
            Some(n) => n
                .as_u64()
                .filter(|x| *x <= 300000)
                .ok_or("资源等待时间无效")?,
        };
        if op.hardware && !op.scope.is_empty() {
            for g in &mut t.grants {
                if g.scope != op.scope {
                    g.revoke("授权范围发生变化")
                }
            }
        }
        self.queue.push(Pending {
            id: id.into(),
            task: t.task_id.clone(),
            index: t.operations.len(),
            keys,
            deadline: Instant::now() + Duration::from_millis(ms),
        });
        self.output.push(op.event());
        t.operations.push(op);
        save(&self.store, t);
        Ok(())
    }

    // 不阻塞 stdin；等待中的写申请只阻挡冲突者，不妨碍独立工程。
    fn schedule(&mut self) {
        for req in std::mem::take(&mut self.queue) {
            let t = self.tasks.get_mut(&req.task).unwrap();
            let op = &mut t.operations[req.index];
            if op.phase != "preparing" {
                self.output.push(op.event());
                self.output.push(reply(&req.id, Err(op.reason.clone())));
                continue;
            }
            if !op.owner.is_empty() && Instant::now() >= req.deadline {
                let why = format!("资源等待超时，持有者 {}", op.owner);
                cancel_op(op, &why);
                self.output.push(op.event());
                self.output.push(reply(&req.id, Err(why)));
                save(&self.store, t);
                continue;
            }
            let owner = self
                .queue
                .iter()
                .find(|q| leases::conflicts(&req.keys, &q.keys))
                .map(|q| format!("早先的资源请求 · {}", q.task))
                .or_else(|| self.registry.acquire(op, &req.keys));
            if let Some(owner) = owner {
                if Instant::now() >= req.deadline {
                    cancel_op(op, &format!("资源等待超时，持有者 {owner}"));
                    self.output.push(op.event());
                    self.output.push(reply(&req.id, Err(op.reason.clone())));
                    save(&self.store, t);
                } else {
                    if op.owner != owner {
                        op.owner = owner;
                        self.output.push(op.event());
                        save(&self.store, t);
                    }
                    self.queue.push(req)
                }
            } else {
                op.owner.clear();
                op.mark("waiting");
                self.output.push(op.event());
                save(&self.store, t);
                let granted = t.has_grant(&t.operations[req.index]);
                self.output
                    .push(reply(&req.id, Ok(json!({"granted":granted}))));
            }
        }
    }

    fn step(&mut self, method: &str, p: &Value) -> Fallible<Value> {
        let t = self
            .tasks
            .get_mut(field(p, "taskId")?)
            .ok_or("任务不存在")?;
        run(t, p)?;
        let i = t.find(field(p, "operationId")?)?;
        let mut answer = json!(true);
        let mut release = false;
        if matches!(method, "grantCheck" | "authorize" | "dispatch") {
            t.running()?
        }
        match method {
            "grantCheck" => {
                let scope = field(p, "scope")?;
                let erase = flag(p, "erase")?;
                let op = &mut t.operations[i];
                op.require("waiting")?;
                if !op.hardware {
                    return Err("软件操作不能申请硬件授权".into());
                }
                op.scope = scope.into();
                op.erase |= erase;
                op.download = flag(p,"download")?;
                op.session = text(p,"session");
                for g in &mut t.grants {
                    if g.revoked_at.is_some(){continue}
                    if g.scope != scope || (!g.session.is_empty() && !op.session.is_empty() && g.session != op.session) {
                        g.revoke("授权范围或调试连接发生变化")
                    } else if g.session.is_empty() && !op.session.is_empty() {
                        // UV4 命令行下载无调试连接。首次进入调试后再绑定本轮连接。
                        g.session.clone_from(&op.session);
                    }
                }
                answer = json!(t.has_grant(&t.operations[i]));
            }
            "authorize" => {
                let op = &t.operations[i];
                op.require("waiting")?;
                if !flag(p, "allowed")? {
                    let reason = text(p, "reason");
                    if op.hardware {
                        t.revoke("本次权限检查未通过")
                    }
                    cancel_op(
                        &mut t.operations[i],
                        if reason.is_empty() {
                            "权限检查未通过"
                        } else {
                            &reason
                        },
                    );
                    release = true;
                    answer = json!(false);
                } else {
                    if op.hardware {
                        op.check_scope(p)?;
                        let confirmed = flag(p, "confirmed")?;
                        if !confirmed && (op.erase || !t.has_grant(op)) {
                            return Err("缺少当前范围的独立硬件授权，擦除须逐次确认".into());
                        }
                        if confirmed {
                            let grant = Grant::from_op(op, flag(p, "reusable")?);
                            t.revoke("已由新授权替换");
                            t.grants.push(grant)
                        }
                    }
                    t.operations[i].mark("authorized");
                }
            }
            "dispatch" => {
                let op = &t.operations[i];
                op.require("authorized")?;
                op.check_scope(p)?;
                if op.hardware && !t.has_grant(op) {
                    return Err("硬件授权已撤销或范围不符".into());
                }
                // 先登记危险租约，再写任务，最后才发派发许可。任何一步失败均不能启动驱动。
                self.registry.issue(op)?;
                for g in &mut t.grants {
                    if g.operation_id == op.operation_id && !g.reusable {
                        g.revoke("单次授权已派发")
                    }
                }
                t.operations[i].mark("dispatched");
            }
            "returned" => {
                let op = &mut t.operations[i];
                op.require("dispatched")?;
                op.result = p["result"].clone();
                op.mark("returned");
            }
            "finish" => {
                let status = field(p, "status")?;
                let op = &mut t.operations[i];
                if !matches!(status, "completed" | "failed" | "cancelled" | "unknown") {
                    return Err("结束状态无效".into());
                }
                if status == "cancelled" && op.phase == "cancelled" {
                    // 用户接管与驱动取消可能同时到达，只补回最后的证据，不重复释放租约。
                    if op.result.is_null() && p.get("result").is_some() {
                        op.result = p["result"].clone();
                        save(&self.store, t);
                    }
                    return Ok(answer);
                }
                if !op.pending() && !op.issued() {
                    return Err("操作已结束，请勿重复提交".into());
                }
                if status == "completed" {
                    op.require("returned")?
                }
                if status == "unknown" && !op.issued() {
                    return Err("未派发的命令不能标为结果未知".into());
                }
                // 模型规划或其他纯读调用没有写入或硬件副作用。报错仍保留，不隔离无关资源。
                let status = if status == "unknown" && !op.sensitive() {
                    "cancelled"
                } else {
                    status
                };
                let unknown = status == "unknown" || (op.phase == "dispatched" && op.sensitive());
                if let Some(v) = p.get("result") {
                    op.result = v.clone()
                }
                op.reason = text(p, "reason");
                if !unknown && status == "completed" {
                    op.mark("verified")
                }
                op.owner.clear();
                op.mark(if unknown { "unknown" } else { status });
                let hardware = op.hardware;
                if unknown {
                    if op.reason.is_empty() {
                        op.reason = "命令已发出，结果待核对".into()
                    }
                    if t.status == "running" {
                        t.status = "interrupted".into();
                        t.reason = op.reason.clone();
                    }
                    t.revoke("命令结果未知");
                } else {
                    release = true;
                    if hardware && status != "completed" {
                        t.revoke("硬件操作失败或已取消")
                    }
                }
            }
            _ => unreachable!(),
        }
        save(&self.store, t);
        let op = &t.operations[i];
        if release {
            self.registry.release(op)
        }
        self.output.push(op.event());
        if op.phase == "unknown" {
            let id = t.task_id.clone();
            self.cancel_pending(&id, false, "先核对未知命令");
        }
        Ok(answer)
    }
    fn cancel_pending(&mut self, id: &str, hardware_only: bool, why: &str) {
        let t = self.tasks.get_mut(id).unwrap();
        let mut cancelled = vec![];
        for (i, op) in t.operations.iter_mut().enumerate() {
            if op.pending() && (!hardware_only || op.hardware) {
                cancel_op(op, why);
                cancelled.push(i);
                self.output.push(op.event())
            }
        }
        save(&self.store, t);
        for i in cancelled {
            self.registry.release(&t.operations[i])
        }
    }
    fn control(&mut self, p: &Value) -> Fallible<Value> {
        let id = field(p, "taskId")?;
        let action = field(p, "action")?;
        let t = self.tasks.get_mut(id).ok_or("任务不存在")?;
        if p.get("runId").is_some() {
            run(t, p)?
        }
        let note = text(p, "reason");
        if action == "reconcile" {
            if !flag(p, "checked")? || note.trim().is_empty() {
                return Err("核对现场后须填写结果说明".into());
            }
            let i = t.find(field(p, "operationId")?)?;
            let op = &mut t.operations[i];
            op.require("unknown")?;
            op.mark("reconciled");
            op.reason = note;
            self.output.push(op.event());
            save(&self.store, t);
            self.registry.release(&t.operations[i]);
            return Ok(t.view(true));
        }
        let status = match action {
            "pause" => "paused",
            "stop" => "stopped",
            "correct" => "corrected",
            "takeover" => "takeover",
            "interrupt" => "interrupted",
            "complete" => "completed",
            "fail" => "failed",
            "revoke" => "",
            _ => return Err("未知任务控制".into()),
        };
        if matches!(action, "complete" | "fail") {
            if t.status == "interrupted" && t.operations.iter().any(|op| op.phase == "unknown") {
                return Ok(t.view(true));
            }
            t.running()?;
            if action == "complete"
                && t.operations
                    .iter()
                    .any(|o| o.issued() || o.pending() || o.phase == "unknown")
            {
                return Err("仍有未结束或待核对的操作".into());
            }
        }
        if !status.is_empty() {
            t.status = status.into();
            t.reason = note.clone();
        }
        let why = if note.is_empty() { action } else { &note };
        t.revoke(why);
        // 停止后只释放未派发的请求；已经发出的命令必须等真实返回或转入隔离。
        self.cancel_pending(id, action == "revoke", why);
        Ok(self.tasks[id].view(true))
    }
}
