//! Saves and restores the whole clipboard around a synthetic copy, so images,
//! files and formatted text the user had copied survive a voice command.

#[cfg(windows)]
mod imp {
    use windows::Win32::{
        Foundation::{GlobalFree, HANDLE, HGLOBAL},
        System::{
            DataExchange::{
                CloseClipboard, EmptyClipboard, EnumClipboardFormats, GetClipboardData,
                OpenClipboard, SetClipboardData,
            },
            Memory::{GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock, GMEM_MOVEABLE},
        },
    };

    /// Larger content is left out rather than copied on every voice command.
    const MAX_BYTES: usize = 128 * 1024 * 1024;

    pub struct Snapshot(Vec<(u32, Vec<u8>)>);

    struct Open;
    impl Open {
        fn new() -> Option<Self> {
            for _ in 0..20 {
                if unsafe { OpenClipboard(None) }.is_ok() {
                    return Some(Self);
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            None
        }
    }
    impl Drop for Open {
        fn drop(&mut self) {
            let _ = unsafe { CloseClipboard() };
        }
    }

    /// Formats whose handle is a GDI object or belongs to one application.
    /// Windows recreates CF_BITMAP from the CF_DIB that is saved.
    fn is_memory_format(format: u32) -> bool {
        !matches!(format, 2 | 3 | 9 | 14 | 0x80..=0x8E | 0x200..=0x3FF)
    }

    impl Snapshot {
        /// `None` when the clipboard could not be read completely; the caller
        /// must then leave it alone.
        pub fn take() -> Option<Self> {
            let _open = Open::new()?;
            let mut saved = Vec::new();
            let mut total = 0;
            let mut format = 0;
            loop {
                format = unsafe { EnumClipboardFormats(format) };
                if format == 0 {
                    break;
                }
                if !is_memory_format(format) {
                    continue;
                }
                // SAFETY: the clipboard stays open, so the handle is valid while
                // it is locked, and exactly `GlobalSize` bytes are read.
                let bytes = unsafe {
                    let Ok(handle) = GetClipboardData(format) else {
                        continue;
                    };
                    let memory = HGLOBAL(handle.0);
                    let size = GlobalSize(memory);
                    total += size;
                    if total > MAX_BYTES {
                        return None;
                    }
                    let source = GlobalLock(memory);
                    if source.is_null() {
                        continue;
                    }
                    let bytes = std::slice::from_raw_parts(source.cast::<u8>(), size).to_vec();
                    let _ = GlobalUnlock(memory);
                    bytes
                };
                saved.push((format, bytes));
            }
            Some(Self(saved))
        }

        pub fn restore(self) {
            let Some(_open) = Open::new() else {
                log::warn!("clipboard: could not restore the previous content");
                return;
            };
            // SAFETY: each block is allocated, filled and handed to Windows, or
            // freed here when Windows does not take it.
            unsafe {
                let _ = EmptyClipboard();
                for (format, bytes) in self.0 {
                    let Ok(memory) = GlobalAlloc(GMEM_MOVEABLE, bytes.len().max(1)) else {
                        continue;
                    };
                    let target = GlobalLock(memory);
                    if target.is_null() {
                        let _ = GlobalFree(Some(memory));
                        continue;
                    }
                    std::ptr::copy_nonoverlapping(bytes.as_ptr(), target.cast(), bytes.len());
                    let _ = GlobalUnlock(memory);
                    if SetClipboardData(format, Some(HANDLE(memory.0))).is_err() {
                        let _ = GlobalFree(Some(memory));
                    }
                }
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub struct Snapshot(Option<String>);
    impl Snapshot {
        pub fn take() -> Option<Self> {
            let mut clipboard = arboard::Clipboard::new().ok()?;
            Some(Self(clipboard.get_text().ok()))
        }
        pub fn restore(self) {
            if let (Ok(mut clipboard), Some(text)) = (arboard::Clipboard::new(), self.0) {
                let _ = clipboard.set_text(text);
            }
        }
    }
}

pub use imp::Snapshot;
