use crate::store::{Fallible, now};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub fn field<'a>(params: &'a Value, name: &str) -> Fallible<&'a str> {
    params[name]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| format!("缺少 {name}"))
}
pub fn text(params: &Value, name: &str) -> String {
    params[name].as_str().unwrap_or_default().into()
}
pub fn flag(params: &Value, name: &str) -> Fallible<bool> {
    match params.get(name) {
        None => Ok(false),
        Some(x) => x.as_bool().ok_or_else(|| format!("{name} 必须为布尔值")),
    }
}
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Resource {
    pub key: String,
    pub mode: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    phase: String,
    at: u64,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    pub task_id: String,
    pub run_id: String,
    pub operation_id: String,
    pub tool: String,
    pub resources: Vec<Resource>,
    pub hardware: bool,
    pub erase: bool,
    pub scope: String,
    #[serde(default)]
    pub download: bool,
    #[serde(default)]
    pub session: String,
    pub phase: String,
    pub created_at: u64,
    pub updated_at: u64,
    pub reason: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub owner: String,
    pub meta: Value,
    pub result: Value,
    pub history: Vec<Step>,
}
impl Operation {
    pub fn create(p: &Value) -> Fallible<Self> {
        let resources: Vec<Resource> =
            serde_json::from_value(p["resources"].clone()).map_err(|_| "资源列表无效")?;
        let hardware = flag(p, "hardware")?;
        let erase = flag(p, "erase")?;
        if erase && !hardware {
            return Err("擦除必须单独申请硬件权限".into());
        }
        if hardware && !resources.iter().any(|r| r.mode == "write") {
            return Err("硬件操作缺少独占资源".into());
        }
        let mut op = Self {
            task_id: field(p, "taskId")?.into(),
            run_id: field(p, "runId")?.into(),
            operation_id: field(p, "operationId")?.into(),
            tool: field(p, "tool")?.into(),
            hardware,
            erase,
            scope: text(p, "scope"),
            download: false,
            session: String::new(),
            created_at: now(),
            updated_at: now(),
            resources,
            phase: String::new(),
            reason: String::new(),
            meta: p["meta"].clone(),
            result: Value::Null,
            history: vec![],
            owner: String::new(),
        };
        op.mark("preparing");
        Ok(op)
    }
    pub fn mark(&mut self, phase: &str) {
        self.phase = phase.into();
        self.updated_at = now();
        self.history.push(Step {
            phase: phase.into(),
            at: self.updated_at,
        })
    }
    pub fn require(&self, phase: &str) -> Fallible<()> {
        if self.phase == phase {
            Ok(())
        } else {
            Err(format!("操作阶段不符：当前 {}，需要 {phase}", self.phase))
        }
    }
    pub fn pending(&self) -> bool {
        matches!(self.phase.as_str(), "preparing" | "waiting" | "authorized")
    }
    pub fn issued(&self) -> bool {
        matches!(self.phase.as_str(), "dispatched" | "returned")
    }
    pub fn sensitive(&self) -> bool {
        self.hardware || self.resources.iter().any(|r| r.mode == "write")
    }
    pub fn check_scope(&self, p: &Value) -> Fallible<()> {
        if self.hardware && (self.scope.trim().is_empty() || self.scope != field(p, "scope")?) {
            return Err("设备、工程或硬件授权范围已变化，请重新核对".into());
        }
        Ok(())
    }
    pub fn event(&self) -> Value {
        json!({"event":"progress","taskId":self.task_id,"runId":self.run_id,
          "operationId":self.operation_id,"phase":self.phase,"owner":self.owner})
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    pub scope: String,
    #[serde(default)]
    pub download: bool,
    #[serde(default)]
    pub session: String,
    pub at: u64,
    pub erase: bool,
    pub reusable: bool,
    pub run_id: String,
    pub operation_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revoked_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}
impl Grant {
    pub fn from_op(op: &Operation, reusable: bool) -> Self {
        Self {
            scope: op.scope.clone(),
            download: op.download,
            session: op.session.clone(),
            at: now(),
            erase: op.erase,
            reusable: reusable && !op.erase,
            operation_id: op.operation_id.clone(),
            run_id: op.run_id.clone(),
            revoked_at: None,
            reason: None,
        }
    }
    pub fn revoke(&mut self, reason: &str) {
        if self.revoked_at.is_none() {
            self.revoked_at = Some(now());
            self.reason = Some(reason.into())
        }
    }
    pub fn valid(&self, op: &Operation) -> bool {
        self.revoked_at.is_none()
            && self.run_id == op.run_id
            && self.scope == op.scope
            && (!op.download || self.download)
            && (op.session.is_empty() || op.session == self.session)
            && !op.scope.is_empty()
            && ((self.reusable && !op.erase) || self.operation_id == op.operation_id)
    }
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub run_id: String,
    pub goal: String,
    pub at: u64,
    pub state: Value,
    pub snapshot: Value,
    pub reason: String,
    pub status: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub schema: u32,
    pub task_id: String,
    pub run_id: String,
    pub project: String,
    pub target: String,
    pub goal: String,
    pub status: String,
    pub reason: String,
    pub created_at: u64,
    pub updated_at: u64,
    pub state: Value,
    pub snapshot: Value,
    pub operations: Vec<Operation>,
    pub grants: Vec<Grant>,
    pub runs: Vec<Run>,
}
impl Task {
    pub fn valid_snapshot(&self) -> bool {
        if self.schema != 1 || self.runs.last().is_none_or(|r| r.run_id != self.run_id) {
            return false;
        }
        let mut ids = std::collections::HashSet::new();
        self.operations.iter().all(|o| {
            o.task_id == self.task_id
                && ids.insert(&o.operation_id)
                && self.runs.iter().any(|r| r.run_id == o.run_id)
                && o.history.last().is_some_and(|step| step.phase == o.phase)
                && (o.pending()
                    || o.issued()
                    || matches!(
                        o.phase.as_str(),
                        "completed" | "failed" | "cancelled" | "unknown" | "reconciled"
                    ))
        })
    }
    pub fn new(id: &str, p: &Value) -> Fallible<Self> {
        if id.len() > 96 {
            return Err("任务 ID 超长".into());
        }
        Ok(Self {
            schema: 1,
            task_id: id.into(),
            run_id: String::new(),
            project: p["project"].as_str().ok_or("缺少 project")?.into(),
            target: p["target"].as_str().ok_or("缺少 target")?.into(),
            goal: String::new(),
            status: String::new(),
            reason: String::new(),
            created_at: now(),
            updated_at: now(),
            state: Value::Null,
            snapshot: Value::Null,
            operations: vec![],
            grants: vec![],
            runs: vec![],
        })
    }
    pub fn resume(&mut self, p: &Value) -> Fallible<()> {
        let run = field(p, "runId")?;
        let goal = field(p, "goal")?;
        if !self.runs.is_empty() {
            if self.status == "running"
                || self
                    .operations
                    .iter()
                    .any(|op| op.pending() || op.issued() || op.phase == "unknown")
            {
                return Err("上轮尚在运行或存在未核对的结果，请先核对现场".into());
            }
            if !flag(p, "checked")? || p["project"] != self.project || p["target"] != self.target {
                return Err("必须核对原工程、目标和现场后再开始新一轮".into());
            }
            let last = self.runs.last_mut().unwrap();
            last.state = self.state.take();
            last.snapshot = self.snapshot.take();
            last.reason = std::mem::take(&mut self.reason);
            last.status = std::mem::take(&mut self.status);
            self.revoke("开始新一轮");
        }
        self.run_id = run.into();
        self.status = "running".into();
        self.goal = goal.into();
        self.state = p["state"].clone();
        self.snapshot = p["snapshot"].clone();
        self.updated_at = now();
        self.runs.push(Run {
            run_id: self.run_id.clone(),
            goal: self.goal.clone(),
            at: self.updated_at,
            state: Value::Null,
            snapshot: Value::Null,
            status: "running".into(),
            reason: String::new(),
        });
        Ok(())
    }
    pub fn revoke(&mut self, reason: &str) {
        for grant in &mut self.grants {
            grant.revoke(reason)
        }
    }
    pub fn has_grant(&self, op: &Operation) -> bool {
        self.grants.iter().any(|g| g.valid(op))
    }
    pub fn running(&self) -> Fallible<()> {
        if self.status == "running" {
            Ok(())
        } else {
            Err("任务已暂停、结束或中断，请核对后再继续".into())
        }
    }
    pub fn find(&self, id: &str) -> Fallible<usize> {
        self.operations
            .iter()
            .position(|op| op.operation_id == id && op.run_id == self.run_id)
            .ok_or("本轮操作不存在".into())
    }
    pub fn view(&self, full: bool) -> Value {
        let mut v = json!(self);
        if !full {
            let task = v.as_object_mut().unwrap();
            task.remove("state");
            task.remove("snapshot");
            for op in task.get_mut("operations").unwrap().as_array_mut().unwrap() {
                let item = op.as_object_mut().unwrap();
                item.remove("meta");
                item.remove("result");
            }
            for run in task.get_mut("runs").unwrap().as_array_mut().unwrap() {
                let item = run.as_object_mut().unwrap();
                item.remove("state");
                item.remove("snapshot");
            }
        }
        v
    }
}
