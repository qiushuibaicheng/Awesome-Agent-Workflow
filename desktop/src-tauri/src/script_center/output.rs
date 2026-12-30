use serde::Serialize;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt};

pub(super) const OUTPUT_LIMIT: usize = 128 * 1024;

#[derive(Serialize, Debug)]
pub struct Output {
    pub stream: &'static str,
    pub text: String,
}

/// 每个流分别限额，避免大量标准输出挤掉报错。达到上限后仍排空管道。
pub(super) struct Capture {
    stream: &'static str,
    may_use_oem: bool,
    bytes: Vec<u8>,
    received: usize,
    text: String,
    pub truncated: bool,
}

impl Capture {
    pub fn new(stream: &'static str, may_use_oem: bool) -> Self {
        Self {
            stream,
            may_use_oem,
            bytes: Vec::new(),
            received: 0,
            text: String::new(),
            truncated: false,
        }
    }

    pub async fn read(&mut self, mut pipe: impl AsyncRead + Unpin, send: &impl Fn(Output)) {
        let mut buf = [0u8; 8192];
        let mut flush = tokio::time::interval(Duration::from_millis(40));
        flush.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut pending = false;
        loop {
            tokio::select! {
                read = pipe.read(&mut buf) => {
                    let size = match read {
                        Ok(0) => break,
                        Ok(n) => n,
                        Err(_) => {
                            self.truncated = true;
                            break;
                        }
                    };
                    self.add(&buf[..size]);
                    pending = true;
                },
                _ = flush.tick(), if pending => {
                    self.emit(send, false);
                    pending = false;
                }
            }
        }
        self.emit(send, true);
    }

    fn add(&mut self, data: &[u8]) {
        let take = data.len().min(OUTPUT_LIMIT - self.received);
        self.received += take;
        self.truncated |= take < data.len();
        self.bytes.extend_from_slice(&data[..take]);
    }

    fn emit(&mut self, send: &impl Fn(Output), finished: bool) {
        // 未收完一个 UTF-8 字符时，留到下一次回调。避免跨块中文被替换为乱码。
        let bytes = &self.bytes;
        let mut end = bytes.len();
        if !finished && self.may_use_oem && std::str::from_utf8(bytes).is_err() {
            // 老版 PowerShell 的多字节代码页没有 UTF-8 的续字节标识，等到行尾再解码。
            end = bytes
                .iter()
                .rposition(|&b| b == b'\n' || b == b'\r')
                .map_or(0, |i| i + 1);
        } else if !finished || self.truncated {
            if let Some(start) = bytes.iter().rposition(|b| b & 0xc0 != 0x80) {
                if std::str::from_utf8(&bytes[start..]).is_err_and(|e| e.error_len().is_none()) {
                    end = start;
                }
            }
        }
        if end == 0 {
            return;
        }
        let mut text = if self.may_use_oem && std::str::from_utf8(&bytes[..end]).is_err() {
            // 脚本调用的工具可能输出 UTF-8。不能因某一行使用 OEM 而破坏同一批的其他行。
            bytes[..end]
                .split_inclusive(|&b| b == b'\n' || b == b'\r')
                .map(crate::process_output::decode)
                .collect()
        } else {
            String::from_utf8_lossy(&bytes[..end]).into_owned()
        };
        self.bytes.drain(..end);
        // OEM 转 UTF-8 或坏字节替换均有可能增大输出，解码后也执行限额。
        let remaining = OUTPUT_LIMIT - self.text.len();
        if text.len() > remaining {
            text.truncate(text.floor_char_boundary(remaining));
            self.truncated = true;
            self.received = OUTPUT_LIMIT;
        }
        self.text.push_str(&text);
        if !text.is_empty() {
            send(Output {
                stream: self.stream,
                text,
            });
        }
    }

    pub fn finish(mut self, send: &impl Fn(Output)) -> (String, bool) {
        self.emit(send, true);
        (self.text, self.truncated)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn preserves_multibyte_stream_boundaries_even_after_invalid_bytes() {
        let live = RefCell::new(String::new());
        let send = |o: Output| live.borrow_mut().push_str(&o.text);
        let mut capture = Capture::new("stderr", false);
        let mut bytes = vec![0xff];
        bytes.extend("中文日志🎯".as_bytes());
        for byte in bytes {
            capture.add(&[byte]);
            capture.emit(&send, false);
        }
        let (final_text, truncated) = capture.finish(&send);
        assert!(!truncated);
        assert_eq!(final_text, "�中文日志🎯");
        assert_eq!(*live.borrow(), final_text);
    }

    #[test]
    fn bounds_decoded_output_and_truncates_at_character_boundaries() {
        let mut capture = Capture::new("stdout", false);
        capture.add(&vec![0xff; OUTPUT_LIMIT]);
        let (text, truncated) = capture.finish(&|_| {});
        assert!(truncated);
        assert!(text.len() <= OUTPUT_LIMIT);
        let mut capture = Capture::new("stdout", false);
        capture.add("汉".repeat(OUTPUT_LIMIT / 3 + 1).as_bytes());
        let (text, truncated) = capture.finish(&|_| {});
        assert!(truncated);
        assert_eq!(text, "汉".repeat(OUTPUT_LIMIT / 3));
    }

    #[test]
    fn streaming_and_final_output_agree_across_chunk_schedules() {
        let expected = "日志 🚀 分片\n下一行\r\n".repeat(23);
        for seed in 1u32..=128 {
            let live = RefCell::new(String::new());
            let send = |o: Output| live.borrow_mut().push_str(&o.text);
            let mut capture = Capture::new("stdout", seed % 2 == 0);
            let mut bytes = expected.as_bytes();
            let mut state = seed;
            while !bytes.is_empty() {
                state = state.wrapping_mul(1664525).wrapping_add(1013904223);
                let len = (1 + (state as usize % 17)).min(bytes.len());
                capture.add(&bytes[..len]);
                capture.emit(&send, false);
                bytes = &bytes[len..];
            }
            let (text, truncated) = capture.finish(&send);
            assert!(!truncated);
            assert_eq!(text, expected, "seed={seed}");
            assert_eq!(*live.borrow(), text, "seed={seed}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn buffers_multibyte_oem_until_a_complete_line() {
        let mut capture = Capture::new("stderr", true);
        let bytes = [0xd6, 0xd0, 0xce, 0xc4, b'\n'];
        let live = RefCell::new(String::new());
        let send = |o: Output| live.borrow_mut().push_str(&o.text);
        for b in bytes {
            capture.add(&[b]);
            capture.emit(&send, false);
        }
        let (text, _) = capture.finish(&send);
        assert_eq!(text, crate::process_output::decode(&bytes));
        assert_eq!(*live.borrow(), text);
        let mut mixed = Capture::new("stdout", true);
        mixed.add("中文\n".as_bytes());
        mixed.add(&bytes);
        assert_eq!(mixed.finish(&|_| {}).0, format!("中文\n{text}"));
    }
}
