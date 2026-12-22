//! 只解析离线 CSV。输入约定一帧占一行，时间戳为微秒，单寄存器 03 应答为无符号值。
#![forbid(unsafe_code)]
use std::fmt::Write;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::process::ExitCode;

fn crc(data: &[u8]) -> u16 {
    let mut value = u16::MAX;
    for &byte in data {
        value ^= u16::from(byte);
        for _ in 0..8 {
            value = (value >> 1) ^ if value & 1 != 0 { 0xa001 } else { 0 };
        }
    }
    value
}
#[derive(PartialEq, Debug)]
enum Frame {
    Value(u16),
    Crc,
    Exception,
    Other,
    Bad,
}

fn decode(hex: &str, unit: u8) -> Frame {
    let mut bytes = [0_u8; 256];
    let mut n = 0;
    let mut high = None;
    for c in hex.bytes().filter(|x| !x.is_ascii_whitespace()) {
        let Some(digit) = (c as char).to_digit(16) else {
            return Frame::Bad;
        };
        if let Some(a) = high.take() {
            if n == bytes.len() {
                return Frame::Bad;
            }
            bytes[n] = a | digit as u8;
            n += 1;
        } else {
            high = Some((digit as u8) << 4);
        }
    }
    if high.is_some() || n < 5 {
        return Frame::Bad;
    }
    if bytes[0] != unit {
        return Frame::Other;
    }
    if crc(&bytes[..n - 2]) != u16::from_le_bytes([bytes[n - 2], bytes[n - 1]]) {
        return Frame::Crc;
    }
    match &bytes[..n - 2] {
        [_, 3, 2, hi, lo] => Frame::Value(u16::from_be_bytes([*hi, *lo])),
        [_, 0x83, _] => Frame::Exception,
        _ => Frame::Bad,
    }
}

#[derive(Default)]
struct Stats {
    total: usize,
    crc: usize,
    exceptions: usize,
    invalid: usize,
    other: usize,
    sum: u64,
    min: Option<u16>,
    max: Option<u16>,
    samples: Vec<(u64, u16)>,
}
fn parse(reader: impl BufRead, unit: u8) -> Result<Stats, String> {
    if !(1..=247).contains(&unit) {
        return Err("站号须为 1–247".into());
    }
    let mut result = Stats::default();
    let mut lines = reader.lines();
    let header = lines
        .next()
        .transpose()
        .map_err(|e| e.to_string())?
        .unwrap_or_default();
    if header.trim_start_matches('\u{feff}').trim() != "time_us,frame" {
        return Err("首行应为 time_us,frame".into());
    }
    let mut last = 0;
    for (i, row) in lines.enumerate() {
        let line = row.map_err(|e| e.to_string())?;
        if line.trim().is_empty() {
            continue;
        }
        if line.len() > 1024 || result.total >= 4_000_000 {
            return Err("数据超过 400 万行或单行超过 1 KiB".into());
        }
        let (time, packet) = line
            .split_once(',')
            .ok_or_else(|| format!("第 {} 行缺少分隔符", i + 2))?;
        let ts = time
            .trim()
            .parse::<u64>()
            .map_err(|_| format!("第 {} 行时间无效", i + 2))?;
        if ts < last || ts > 9_007_199_254_740_991 {
            return Err(format!("第 {} 行时间倒退或越界", i + 2));
        }
        last = ts;
        result.total += 1;
        match decode(packet, unit) {
            Frame::Crc => result.crc += 1,
            Frame::Exception => result.exceptions += 1,
            Frame::Other => result.other += 1,
            Frame::Bad => result.invalid += 1,
            Frame::Value(v) => {
                result.samples.push((ts, v));
                result.min = Some(result.min.map_or(v, |a| a.min(v)));
                result.max = Some(result.max.map_or(v, |a| a.max(v)));
                result.sum += u64::from(v);
            }
        }
    }
    if result.total == 0 {
        return Err("文件中没有报文".into());
    }
    Ok(result)
}

// 保留每个区间的最高、最低点以及端点。窗口不接收数百万个数据点。
fn plot(samples: &[(u64, u16)]) -> Vec<(u64, u16)> {
    if samples.len() <= 1600 {
        return samples.to_vec();
    }
    let mut indices = vec![0, samples.len() - 1];
    let step = samples.len().div_ceil(800);
    for (i, chunk) in samples.chunks(step).enumerate() {
        let mut lo = 0;
        let mut hi = 0;
        for (j, (_, v)) in chunk.iter().enumerate() {
            if *v < chunk[lo].1 {
                lo = j
            }
            if *v > chunk[hi].1 {
                hi = j
            }
        }
        indices.extend([i * step + lo, i * step + hi]);
    }
    indices.sort_unstable();
    indices.dedup();
    indices.into_iter().map(|i| samples[i]).collect()
}
fn optional(n: Option<u16>) -> String {
    n.map_or_else(|| "null".into(), |a| a.to_string())
}
fn run() -> Result<(), String> {
    let mut args = std::env::args_os().skip(1);
    let file = File::open(args.next().ok_or("缺少报文文件")?).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > 128 * 1024 * 1024 {
        return Err("仅支持 128 MiB 以内的普通文件".into());
    }
    let unit = args
        .next()
        .and_then(|v| v.to_str()?.parse::<u8>().ok())
        .ok_or("请选择站号")?;
    let s = parse(BufReader::new(file.take(128 * 1024 * 1024)), unit)?;
    let mut json = format!(
        r#"{{"version":1,"unit":{},"total":{},"valid":{},"badCrc":{},"exception":{},"invalid":{},"other":{},"min":{},"max":{},"sum":{},"points":["#,
        unit,
        s.total,
        s.samples.len(),
        s.crc,
        s.exceptions,
        s.invalid,
        s.other,
        optional(s.min),
        optional(s.max),
        s.sum
    );
    for (i, (t, v)) in plot(&s.samples).iter().enumerate() {
        if i != 0 {
            json.push(',')
        }
        write!(json, "[{t},{v}]").unwrap();
    }
    json.push_str("]}");
    println!("{json}");
    Ok(())
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn frames() {
        assert_eq!(crc(b"123456789"), 0x4b37);
        assert_eq!(decode("01 03 02 00 fa 38 07", 1), Frame::Value(250));
        assert_eq!(decode("01 03 02 00 fa 38 06", 1), Frame::Crc);
        assert_eq!(decode("01 83 02 c0 f1", 1), Frame::Exception);
        assert_eq!(decode("01 03 02 00 fa 38 07", 2), Frame::Other);
        for s in ["01 03", "01 03 02 00 fa 38 0", "00 z0"] {
            assert_eq!(decode(s, 1), Frame::Bad)
        }
    }
    #[test]
    fn timeline() {
        let b = b"time_us,frame\r\n2,01030200fa3807\r\n1,018302c0f1\r\n";
        assert!(parse(&b[..], 1).is_err());
        let s = parse(&include_bytes!("../../../samples/Trace/RTU03.csv")[..], 1).unwrap();
        assert_eq!(
            (
                s.total,
                s.samples.len(),
                s.crc,
                s.exceptions,
                s.invalid,
                s.other
            ),
            (12, 8, 1, 1, 1, 1)
        );
    }
    #[test]
    fn extremes() {
        let mut v: Vec<_> = (0..90000).map(|i| (i, 20)).collect();
        v[7788].1 = 0;
        v[7789].1 = 65535;
        let pv = plot(&v);
        assert!(pv.len() <= 1602 && pv.windows(2).all(|a| a[0].0 < a[1].0));
        for i in [0, 7788, 7789, 89999] {
            assert!(pv.contains(&v[i]))
        }
    }
}
