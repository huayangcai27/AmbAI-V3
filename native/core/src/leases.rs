//! 跨核心互斥。全局门只保护申请与释放，进程锁证明持有者是否仍在。
//! 危险命令已派发后，即使进程锁消失，也必须先回原任务核对才可解除隔离。
use crate::{
    model::{Operation, Resource},
    store::{self, Fallible, durable},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, File, TryLockError},
    io,
    path::{Path, PathBuf},
};

#[cfg(windows)]
fn file_id(file: &Path) -> io::Result<String> {
    use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, GetFileInformationByHandle,
    };
    let handle = File::options()
        .access_mode(0)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(file)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // 该句柄由 handle 持有，写入系统结构体期间不会关闭。
    if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(format!(
        "id:{}:{}:{}",
        info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
    ))
}
#[cfg(unix)]
fn file_id(file: &Path) -> io::Result<String> {
    use std::os::unix::fs::MetadataExt;
    let m = file.metadata()?;
    Ok(format!("id:{}:{}", m.dev(), m.ino()))
}

type Keys = BTreeMap<String, bool>;
fn merge(keys: &mut Keys, key: String, write: bool) {
    *keys.entry(key).or_default() |= write
}
fn physical(keys: &mut Keys, path: &Path, write: bool) -> io::Result<()> {
    // 同时锁规范路径和文件 ID。前者覆盖原子替换，后者覆盖不同工程使用的硬链接。
    let mut dir = path;
    let mut real = loop {
        match dir.canonicalize() {
            Ok(p) => break p,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                if dir.symlink_metadata().is_ok() {
                    return Err(io::Error::other("链接指向不存在的文件"));
                }
                dir = dir.parent().ok_or(e)?;
            }
            Err(e) => return Err(e),
        }
    };
    if path == dir {
        merge(keys, file_id(&real)?, write);
    } else {
        let suffix = path.strip_prefix(dir).map_err(io::Error::other)?;
        if suffix
            .components()
            .any(|c| c == std::path::Component::ParentDir)
        {
            return Err(io::Error::other("无效的路径回退"));
        }
        real.push(suffix);
    }
    let name = real
        .to_str()
        .ok_or_else(|| io::Error::other("路径不是有效 UTF-8"))?;
    merge(
        keys,
        format!(
            "path:{}",
            if cfg!(windows) {
                name.to_lowercase()
            } else {
                name.to_owned()
            }
        ),
        write,
    );
    Ok(())
}
pub fn keys(resources: &[Resource]) -> Fallible<Keys> {
    let mut keys = Keys::new();
    for r in resources {
        let write = match r.mode.as_str() {
            "write" => true,
            "read" => false,
            _ => return Err("资源模式无效".into()),
        };
        let k = r.key.trim();
        if k.is_empty() || k.contains('\0') {
            return Err("资源标识无效".into());
        }
        let path = Path::new(k.strip_prefix("file:").unwrap_or(k));
        if path.is_absolute() {
            physical(&mut keys, path, write).map_err(|e| format!("无法核对资源 {k}：{e}"))?;
        } else if k.starts_with("file:") {
            return Err("文件资源必须使用绝对路径".into());
        } else {
            merge(&mut keys, format!("name:{}", k.to_lowercase()), write)
        }
    }
    Ok(keys)
}
pub fn conflicts(a: &Keys, b: &Keys) -> bool {
    let (small, large) = if a.len() < b.len() { (a, b) } else { (b, a) };
    small
        .iter()
        .any(|(key, w)| large.get(key).is_some_and(|v| *v || *w))
}

#[derive(Serialize, Deserialize)]
struct Lease {
    store: String,
    session: String,
    task: String,
    operation: String,
    owner: String,
    keys: Keys,
    issued: bool,
}
impl Lease {
    fn matches(&self, store: &str, op: &Operation) -> bool {
        self.store == store && self.task == op.task_id && self.operation == op.operation_id
    }
}
pub struct Registry {
    dir: PathBuf,
    store: String,
    session: String,
    _life: File,
}
impl Registry {
    pub fn open(dir: &Path, store: &str) -> io::Result<Self> {
        fs::create_dir_all(dir)?;
        let dir = dir.canonicalize()?;
        let session = store::nonce();
        let life = store::open_lock(&dir.join(format!("{session}.live")))?;
        life.try_lock().map_err(io::Error::other)?;
        Ok(Self {
            dir,
            store: store.into(),
            session,
            _life: life,
        })
    }
    fn alive(&self, session: &str) -> bool {
        if session == self.session {
            return true;
        }
        if !session.bytes().all(|b| b.is_ascii_digit() || b == b'-') {
            durable::<()>(Err(io::Error::other("无效的租约编号")))
        }
        let path = self.dir.join(format!("{session}.live"));
        if !durable(path.try_exists()) {
            return false;
        }
        let file = durable(store::open_lock(&path));
        match file.try_lock() {
            Ok(()) => false,
            Err(TryLockError::WouldBlock) => true,
            Err(TryLockError::Error(e)) => durable(Err(e)),
        }
    }
    fn update<R>(&self, mutate: impl FnOnce(&mut Vec<Lease>) -> (bool, R)) -> R {
        let gate = durable(store::open_lock(&self.dir.join("registry.lock")));
        durable(gate.lock());
        let path = self.dir.join("registry.json");
        let mut leases: Vec<Lease> = if durable(path.try_exists()) {
            durable(store::read(&path))
        } else {
            vec![]
        };
        let old_len = leases.len();
        let mut alive = HashMap::new();
        leases.retain(|l| {
            l.issued
                || *alive
                    .entry(l.session.clone())
                    .or_insert_with(|| self.alive(&l.session))
        });
        let (changed, result) = mutate(&mut leases);
        if changed || old_len != leases.len() {
            durable(store::write(&path, &leases))
        }
        result
    }
    // 在独占资料目录后，回收本库上次崩溃时尚未派发的租约。已派发的租约由任务记录核实。
    pub fn recover(
        &self,
        needs_check: impl Fn(&str, &str) -> Option<bool>,
        unknown: Vec<&Operation>,
    ) -> io::Result<()> {
        self.update(|leases| {
            for lease in leases.iter().filter(|l| l.store == self.store) {
                if self.alive(&lease.session) {
                    return (false, Err(io::Error::other("另一实例仍在使用同一任务库")));
                }
                if needs_check(&lease.task, &lease.operation).is_none() {
                    return (false, Err(io::Error::other("未能核对租约对应的任务记录")));
                }
            }
            leases.retain(|l| {
                l.store != self.store || needs_check(&l.task, &l.operation) == Some(true)
            });
            // 便携资料迁移至新锁目录后也不能让其他任务绕过未核对的命令。
            let mut restored = false;
            for op in unknown {
                if !leases.iter().any(|l| l.matches(&self.store, op)) {
                    let keys = match keys(&op.resources) {
                        Ok(k) => k,
                        Err(e) => return (restored, Err(io::Error::other(e))),
                    };
                    leases.push(Lease {
                        store: self.store.clone(),
                        session: self.session.clone(),
                        task: op.task_id.clone(),
                        operation: op.operation_id.clone(),
                        owner: format!("{} · {} · 旧命令待核对", op.task_id, op.tool),
                        keys,
                        issued: true,
                    });
                    restored = true;
                }
            }
            (restored, Ok(()))
        })
    }
    pub fn acquire(&self, op: &Operation, keys: &Keys) -> Option<String> {
        self.update(|leases| {
            for l in leases.iter() {
                if conflicts(&l.keys, keys) {
                    let desc = if l.issued && !self.alive(&l.session) {
                        " · 上次命令结果待核对"
                    } else {
                        ""
                    };
                    return (false, Some(format!("{}{desc}", l.owner)));
                }
            }
            leases.push(Lease {
                store: self.store.clone(),
                session: self.session.clone(),
                task: op.task_id.clone(),
                operation: op.operation_id.clone(),
                keys: keys.clone(),
                owner: format!("PID {} · {} · {}", std::process::id(), op.task_id, op.tool),
                issued: false,
            });
            (true, None)
        })
    }
    pub fn issue(&self, op: &Operation) -> Fallible<()> {
        let fresh = keys(&op.resources)?;
        self.update(|leases| {
            let Some(l) = leases
                .iter_mut()
                .find(|l| l.matches(&self.store, op) && l.session == self.session)
            else {
                return (false, Err("租约已失效，禁止派发".into()));
            };
            if l.keys != fresh {
                return (false, Err("授权期间文件或链接已变化，请重新核对".into()));
            }
            l.issued = op.sensitive();
            (l.issued, Ok(()))
        })
    }
    pub fn release(&self, op: &Operation) {
        self.update(|leases| {
            leases.retain(|l| !l.matches(&self.store, op));
            (false, ())
        })
    }
}
