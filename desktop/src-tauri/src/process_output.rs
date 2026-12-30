//! 桌面宿主和独立命令行共用的输出解码，仅依赖标准库和系统 API。

/// 多数工具输出 UTF-8，部分 Windows 命令行工具仍按系统 OEM 代码页输出。
pub fn decode(bytes: &[u8]) -> String {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_owned();
    }
    #[cfg(windows)]
    if let Ok(len) = i32::try_from(bytes.len()) {
        use windows_sys::Win32::Globalization::{CP_OEMCP, MultiByteToWideChar};
        // 输入切片在调用期间保持不变。先查询所需长度，再写入同等长度的 UTF-16 缓冲区。
        unsafe {
            let size =
                MultiByteToWideChar(CP_OEMCP, 0, bytes.as_ptr(), len, std::ptr::null_mut(), 0);
            if size > 0 {
                let mut wide = vec![0u16; size as usize];
                if MultiByteToWideChar(CP_OEMCP, 0, bytes.as_ptr(), len, wide.as_mut_ptr(), size)
                    == size
                {
                    return String::from_utf16_lossy(&wide);
                }
            }
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}
