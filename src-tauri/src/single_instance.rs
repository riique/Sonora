#[cfg(windows)]
pub struct Instance(windows::Win32::Foundation::HANDLE);
#[cfg(windows)]
impl Drop for Instance {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
#[cfg(windows)]
pub fn acquire() -> Result<Option<Instance>, String> {
    use windows::{
        core::w,
        Win32::{
            Foundation::{GetLastError, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS},
            System::Threading::CreateMutexW,
            UI::WindowsAndMessaging::{FindWindowW, SetForegroundWindow, ShowWindow, SW_RESTORE},
        },
    };
    // An elevated relaunch starts while the parent still holds the mutex;
    // give the parent a moment to exit before treating it as a duplicate.
    let relaunching = crate::elevation::just_relaunched();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    unsafe {
        loop {
            match CreateMutexW(
                None,
                false,
                w!("Local\\HaumeaVoice.Tauri.SingleInstance.v1"),
            ) {
                Ok(mutex) if GetLastError() != ERROR_ALREADY_EXISTS => {
                    return Ok(Some(Instance(mutex)));
                }
                Ok(mutex) => drop(Instance(mutex)),
                // A mutex created by an elevated instance cannot be opened by
                // a normal one: that elevated instance is already running.
                Err(error) if error.code() == ERROR_ACCESS_DENIED.to_hresult() => {}
                Err(error) => return Err(error.to_string()),
            }
            if !relaunching || std::time::Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        if signal_show() {
            return Ok(None);
        }
        if let Ok(window) = FindWindowW(None, w!("Sonora")) {
            let _ = ShowWindow(window, SW_RESTORE);
            let _ = SetForegroundWindow(window);
        }
        Ok(None)
    }
}
#[cfg(windows)]
const SHOW_EVENT: windows::core::PCWSTR = windows::core::w!("Local\\Sonora.ShowWindow.v1");

/// Asks the running instance to show its window. Works even when it is
/// elevated, where Windows refuses direct window calls from a normal process.
#[cfg(windows)]
fn signal_show() -> bool {
    use windows::Win32::{
        Foundation::CloseHandle,
        System::Threading::{OpenEventW, SetEvent, EVENT_MODIFY_STATE},
        UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY},
    };
    unsafe {
        let Ok(event) = OpenEventW(EVENT_MODIFY_STATE, false, SHOW_EVENT) else {
            return false;
        };
        let _ = AllowSetForegroundWindow(ASFW_ANY);
        let signalled = SetEvent(event).is_ok();
        let _ = CloseHandle(event);
        signalled
    }
}

/// Runs `show` whenever another launch asks for the window.
#[cfg(windows)]
pub fn listen_for_show(show: impl Fn() + Send + 'static) {
    use windows::{
        core::w,
        Win32::{
            Security::{
                Authorization::{
                    ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
                },
                PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES,
            },
            System::Threading::{CreateEventW, WaitForSingleObject, INFINITE},
        },
    };
    let spawned = std::thread::Builder::new()
        .name("sonora-show-request".into())
        .spawn(move || unsafe {
            let mut descriptor = PSECURITY_DESCRIPTOR::default();
            // Interactive users may only signal it (EVENT_MODIFY_STATE), from
            // normal integrity up; SYSTEM, admins and the owner have full access.
            if let Err(error) = ConvertStringSecurityDescriptorToSecurityDescriptorW(
                w!("D:(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;OW)(A;;0x0002;;;IU)S:(ML;;NW;;;ME)"),
                SDDL_REVISION_1,
                &mut descriptor,
                None,
            ) {
                log::warn!("single_instance: show request unavailable: {error}");
                return;
            }
            let attributes = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor.0,
                bInheritHandle: false.into(),
            };
            match CreateEventW(Some(&attributes), false, false, SHOW_EVENT) {
                Ok(event) => {
                    while WaitForSingleObject(event, INFINITE).0 == 0 {
                        show();
                    }
                }
                Err(error) => log::warn!("single_instance: show request unavailable: {error}"),
            }
        });
    if let Err(error) = spawned {
        log::warn!("single_instance: {error}");
    }
}
#[cfg(not(windows))]
pub fn listen_for_show(_show: impl Fn() + Send + 'static) {}
#[cfg(not(windows))]
pub fn acquire() -> Result<Option<()>, String> {
    Ok(Some(()))
}
