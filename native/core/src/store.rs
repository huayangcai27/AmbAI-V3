//! 只允许一个核心写同一资料目录。一个任务一个快照，永远先落盘再回复成功。
use crate::model::Task;
use serde::{Serialize, de::DeserializeOwned};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

pub type Fallible<T> = Result<T, String>;
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub fn nonce() -> String {
    format!(
        "{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    )
}

pub fn open_lock(path: &Path) -> io::Result<File> {
    File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
}

pub fn read<T: DeserializeOwned>(path: &Path) -> io::Result<T> {
    serde_json::from_slice(&fs::read(path)?).map_err(io::Error::other)
}

#[cfg(windows)]
fn replace(tmp: &Path, path: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH, MoveFileExW,
    };
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
    let from = wide(tmp);
    let to = wide(path);
    // 两个路径由本模块生成，UTF-16 以 0 结尾，调用期间缓冲区不移动。
    if unsafe {
        MoveFileExW(
            from.as_ptr(),
            to.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}
#[cfg(not(windows))]
fn replace(tmp: &Path, path: &Path) -> io::Result<()> {
    fs::rename(tmp, path)?;
    File::open(path.parent().unwrap())?.sync_all()
}

pub fn write<T: Serialize>(path: &Path, data: &T) -> io::Result<()> {
    let tmp = path.with_extension(format!("{}.pending", nonce()));
    let bytes = serde_json::to_vec(data)?;
    let mut out = File::create_new(&tmp)?;
    out.write_all(&bytes)?;
    out.sync_all()?;
    drop(out);
    replace(&tmp, path)
}

// 写入错误后不允许再从未落盘的内存继续派发。由宿主重连并让用户核对。
pub fn durable<T>(r: io::Result<T>) -> T {
    r.unwrap_or_else(|e| {
        eprintln!("AmbAI Core 持久化或锁状态不可用，已停止派发：{e}");
        std::process::exit(74)
    })
}

pub struct Store {
    pub id: String,
    dir: PathBuf,
    _lock: File,
}
impl Store {
    pub fn open(root: &Path) -> io::Result<(Self, BTreeMap<String, Task>)> {
        let dir = root.join("tasks-v1");
        fs::create_dir_all(&dir)?;
        let dir = dir.canonicalize()?;
        let lock = open_lock(&root.join("core.lock"))?;
        lock.try_lock()
            .map_err(|_| io::Error::other("同一资料目录已有其他核心运行，或文件锁不可用"))?;
        let id_file = root.join("store-id.json");
        let id: String = if id_file.try_exists()? {
            read(&id_file)?
        } else {
            let id = nonce();
            write(&id_file, &id)?;
            id
        };
        let store = Store {
            id,
            dir,
            _lock: lock,
        };
        let mut tasks = BTreeMap::new();
        for e in fs::read_dir(&store.dir)? {
            let p = e?.path();
            if p.extension().is_some_and(|ext| ext == "json") {
                let task: Task = read(&p)?;
                if !task.valid_snapshot()
                    || store.path(&task.task_id) != p
                    || tasks.insert(task.task_id.clone(), task).is_some()
                {
                    return Err(io::Error::other("任务版本、文件身份或索引异常"));
                }
            }
        }
        Ok((store, tasks))
    }
    fn path(&self, id: &str) -> PathBuf {
        // 对 UTF-8 字节编码，避免在 NTFS 上将大小写不同的任务当成同一文件。
        let mut key = String::from("t-");
        for b in id.as_bytes() {
            use std::fmt::Write;
            write!(key, "{b:02x}").unwrap()
        }
        self.dir.join(key + ".json")
    }
    pub fn save(&self, task: &Task) {
        durable(write(&self.path(&task.task_id), task))
    }
}
