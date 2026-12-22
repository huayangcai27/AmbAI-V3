mod engine;
mod leases;
mod model;
mod store;
use engine::Engine;
use serde_json::{Value, json};
use std::{
    env,
    io::{self, BufRead, Write},
    path::PathBuf,
    sync::mpsc::{self, RecvTimeoutError},
    thread,
    time::Duration,
};

fn main() -> io::Result<()> {
    let mut args = env::args_os().skip(1);
    let mut data = None;
    let mut locks = None;
    while let Some(key) = args.next() {
        let value = args
            .next()
            .map(PathBuf::from)
            .ok_or_else(|| io::Error::other("参数缺少路径"))?;
        if key == "--data-dir" {
            data = Some(value)
        } else if key == "--lock-dir" {
            locks = Some(value)
        } else {
            return Err(io::Error::other("未知参数"));
        }
    }
    let data = data.ok_or_else(|| io::Error::other("缺少 --data-dir"))?;
    let locks = locks
        .or_else(|| {
            env::var_os("LOCALAPPDATA").map(|root| PathBuf::from(root).join("AmbAI/core-locks-v1"))
        })
        .ok_or_else(|| io::Error::other("请指定 --lock-dir"))?;
    let mut core = Engine::open(&data, &locks)?;
    let (tx, rx) = mpsc::sync_channel(16);
    thread::spawn(move || {
        let mut input = io::stdin().lock();
        loop {
            let mut line = String::new();
            match input.read_line(&mut line) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    if tx.send(line).is_err() {
                        break;
                    }
                }
            }
        }
    });
    let mut out = io::stdout().lock();
    loop {
        let interval = if core.waiting() { 50 } else { 1000 };
        match rx.recv_timeout(Duration::from_millis(interval)) {
            Ok(line) => match serde_json::from_str::<Value>(&line) {
                Ok(request) => core.receive(request),
                Err(_) => writeln!(out, "{}", json!({"id":"","error":"无效的 JSON 请求"}))?,
            },
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }
        for reply in core.flush() {
            writeln!(out, "{reply}")?
        }
        out.flush()?;
    }
    Ok(())
}
