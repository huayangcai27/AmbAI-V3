// 仅供隔离测试。只允许使用随测试提供的回环地址服务，缺少配置立即退出。
use std::{
    env,
    path::Path,
    process::{exit, Command},
};

fn main() {
    let script = env::var_os("AMBAI_RSP_SCRIPT").expect("isolated test script");
    let python = env::var_os("AMBAI_RSP_PYTHON").expect("test python");
    let file = Path::new(&script);
    if !file.is_absolute()
        || !matches!(
            file.file_name().and_then(|v| v.to_str()),
            Some("rsp.py" | "download-double.py")
        )
    {
        exit(2);
    }
    let result = Command::new(python)
        .args(["-I", "-B", "-u"])
        .arg(script)
        .args(env::args_os().skip(1))
        .status()
        .expect("fixture startup");
    exit(result.code().unwrap_or(2));
}
