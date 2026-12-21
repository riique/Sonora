//! Windows integrity-level helpers.
//!
//! User Interface Privilege Isolation (UIPI) silently drops synthetic input
//! (`SendInput`) sent from a process to a window owned by a process with a
//! higher integrity level. When the user dictates into an app running "as
//! administrator", our simulated `Ctrl+V` never arrives. The only reliable
//! fix is for Sonora itself to run elevated, so this module detects the
//! mismatch and can relaunch the app with the `runas` verb.

/// Argument passed to the elevated child so it waits for the parent to
/// release the single-instance mutex instead of exiting immediately.
pub const ELEVATED_RELAUNCH_ARG: &str = "--elevated-relaunch";

#[cfg(windows)]
mod imp {
    use windows::Win32::{
        Foundation::{CloseHandle, HANDLE},
        Security::{
            GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TokenElevation,
            TokenIntegrityLevel, TOKEN_ELEVATION, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
        },
        System::Threading::{
            GetCurrentProcess, OpenProcess, OpenProcessToken, PROCESS_QUERY_LIMITED_INFORMATION,
        },
    };

    struct Handle(HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }

    fn process_token(process: HANDLE) -> Option<Handle> {
        let mut token = HANDLE::default();
        unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) }.ok()?;
        Some(Handle(token))
    }

    fn integrity_level(token: &Handle) -> Option<u32> {
        unsafe {
            let mut size = 0_u32;
            let _ = GetTokenInformation(token.0, TokenIntegrityLevel, None, 0, &mut size);
            if size == 0 {
                return None;
            }
            let mut buffer = vec![0_u8; size as usize];
            GetTokenInformation(
                token.0,
                TokenIntegrityLevel,
                Some(buffer.as_mut_ptr().cast()),
                size,
                &mut size,
            )
            .ok()?;
            let label = &*(buffer.as_ptr() as *const TOKEN_MANDATORY_LABEL);
            let sid = label.Label.Sid;
            let count = *GetSidSubAuthorityCount(sid);
            if count == 0 {
                return None;
            }
            Some(*GetSidSubAuthority(sid, u32::from(count) - 1))
        }
    }

    pub fn current_process_elevated() -> bool {
        let Some(token) = process_token(unsafe { GetCurrentProcess() }) else {
            return false;
        };
        let mut elevation = TOKEN_ELEVATION::default();
        let mut size = std::mem::size_of::<TOKEN_ELEVATION>() as u32;
        unsafe {
            GetTokenInformation(
                token.0,
                TokenElevation,
                Some((&mut elevation as *mut TOKEN_ELEVATION).cast()),
                size,
                &mut size,
            )
        }
        .is_ok()
            && elevation.TokenIsElevated != 0
    }

    /// `Some(true)` when `process_id` runs at a higher integrity level than
    /// Sonora (UIPI will block our input), `None` when it cannot be determined.
    pub fn process_outranks_us(process_id: u32) -> Option<bool> {
        let ours = integrity_level(&process_token(unsafe { GetCurrentProcess() })?)?;
        let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, process_id) }
            .ok()
            .map(Handle);
        let theirs = match process
            .as_ref()
            .and_then(|process| process_token(process.0))
        {
            Some(token) => integrity_level(&token)?,
            // A same-user, same-integrity process is always queryable; being
            // denied means the target is more privileged than we are.
            None => return Some(!current_process_elevated()),
        };
        Some(theirs > ours)
    }

    pub fn relaunch_elevated() -> Result<(), String> {
        use windows::{
            core::{w, HSTRING, PCWSTR},
            Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL},
        };
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let mut args = vec![super::ELEVATED_RELAUNCH_ARG.to_string()];
        if std::env::args().any(|arg| arg == "--autostart") {
            args.push("--autostart".into());
        }
        let exe = HSTRING::from(exe.as_os_str());
        let params = HSTRING::from(args.join(" "));
        let result = unsafe {
            ShellExecuteW(
                None,
                w!("runas"),
                &exe,
                &params,
                PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        // ShellExecute reports success with a value greater than 32.
        if result.0 as isize > 32 {
            Ok(())
        } else {
            Err("Elevação cancelada ou negada pelo Windows.".into())
        }
    }
}

#[cfg(windows)]
pub use imp::{current_process_elevated, process_outranks_us, relaunch_elevated};

#[cfg(not(windows))]
pub fn current_process_elevated() -> bool {
    false
}

#[cfg(not(windows))]
pub fn process_outranks_us(_process_id: u32) -> Option<bool> {
    Some(false)
}

#[cfg(not(windows))]
pub fn relaunch_elevated() -> Result<(), String> {
    Err("Disponível apenas no Windows.".into())
}

/// Starts an elevated copy of Sonora and terminates this one. Returns only
/// when elevation failed (e.g. the user dismissed the UAC prompt).
pub fn restart_elevated() -> Result<(), String> {
    relaunch_elevated()?;
    log::info!("elevation: elevated instance launched, exiting");
    std::process::exit(0);
}

#[cfg(windows)]
mod autostart {
    use std::os::windows::process::CommandExt;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const RUN_KEY: &str = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const VALUE_NAME: &str = "Sonora";
    const TASK_NAME: &str = "Sonora";

    fn hidden_command(program: &str, args: &[&str]) -> std::process::Command {
        let mut cmd = std::process::Command::new(program);
        cmd.args(args);
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd
    }

    pub(crate) fn escape_xml(input: &str) -> String {
        input
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
            .replace('\'', "&apos;")
    }

    pub(crate) fn task_xml(exe_path: &str) -> String {
        let command = escape_xml(exe_path);
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-16\"?>\r\n\
<Task version=\"1.2\" xmlns=\"http://schemas.microsoft.com/windows/2004/02/mit/task\">\r\n\
  <RegistrationInfo>\r\n\
    <Description>Inicia o Sonora com o Windows com privilegios de administrador.</Description>\r\n\
  </RegistrationInfo>\r\n\
  <Triggers>\r\n\
    <LogonTrigger>\r\n\
      <Enabled>true</Enabled>\r\n\
    </LogonTrigger>\r\n\
  </Triggers>\r\n\
  <Principals>\r\n\
    <Principal id=\"Author\">\r\n\
      <LogonType>InteractiveToken</LogonType>\r\n\
      <RunLevel>HighestAvailable</RunLevel>\r\n\
    </Principal>\r\n\
  </Principals>\r\n\
  <Settings>\r\n\
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>\r\n\
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>\r\n\
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>\r\n\
    <AllowHardTerminate>true</AllowHardTerminate>\r\n\
    <StartWhenAvailable>false</StartWhenAvailable>\r\n\
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>\r\n\
    <AllowStartOnDemand>true</AllowStartOnDemand>\r\n\
    <Enabled>true</Enabled>\r\n\
    <Hidden>false</Hidden>\r\n\
    <RunOnlyIfIdle>false</RunOnlyIfIdle>\r\n\
    <WakeToRun>false</WakeToRun>\r\n\
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>\r\n\
    <Priority>7</Priority>\r\n\
  </Settings>\r\n\
  <Actions Context=\"Author\">\r\n\
    <Exec>\r\n\
      <Command>{command}</Command>\r\n\
      <Arguments>--autostart</Arguments>\r\n\
    </Exec>\r\n\
  </Actions>\r\n\
</Task>\r\n"
        )
    }

    fn encode_utf16le_bom(text: &str) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(2 + text.len() * 2);
        bytes.extend_from_slice(&[0xFF, 0xFE]);
        for unit in text.encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        bytes
    }

    fn has_run_key() -> Result<bool, String> {
        let output = hidden_command("reg", &["query", RUN_KEY, "/v", VALUE_NAME])
            .output()
            .map_err(|e| e.to_string())?;
        Ok(output.status.success())
    }

    fn delete_run_key() {
        let _ = hidden_command("reg", &["delete", RUN_KEY, "/v", VALUE_NAME, "/f"]).output();
    }

    fn set_run_key(exe_path: &str) -> Result<(), String> {
        let val = format!("\"{exe_path}\" --autostart");
        let status = hidden_command(
            "reg",
            &[
                "add", RUN_KEY, "/v", VALUE_NAME, "/t", "REG_SZ", "/d", &val, "/f",
            ],
        )
        .status()
        .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Falha ao configurar inicialização no registro.".into())
        }
    }

    fn has_task() -> Result<bool, String> {
        let output = hidden_command("schtasks", &["/Query", "/TN", TASK_NAME])
            .output()
            .map_err(|e| e.to_string())?;
        Ok(output.status.success())
    }

    fn delete_task() -> Result<(), String> {
        if !has_task().unwrap_or(false) {
            return Ok(());
        }
        let status = hidden_command("schtasks", &["/Delete", "/TN", TASK_NAME, "/F"])
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Falha ao remover a tarefa agendada de inicialização.".into())
        }
    }

    fn create_elevated_task(exe_path: &str) -> Result<(), String> {
        if !super::current_process_elevated() {
            return Err(
                "Abra o Sonora como administrador para configurar a inicialização direta sem aviso do Windows."
                    .into(),
            );
        }
        let xml_path = std::env::temp_dir().join(format!(
            "sonora-autostart-{}-{}.xml",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let xml_bytes = encode_utf16le_bom(&task_xml(exe_path));
        std::fs::write(&xml_path, xml_bytes).map_err(|e| e.to_string())?;
        let xml_path_str = xml_path.to_string_lossy().into_owned();
        let output = hidden_command(
            "schtasks",
            &["/Create", "/TN", TASK_NAME, "/XML", &xml_path_str, "/F"],
        )
        .output();
        let _ = std::fs::remove_file(&xml_path);
        let output = output.map_err(|e| e.to_string())?;
        if output.status.success() {
            Ok(())
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let detail = stderr.trim();
            if detail.is_empty() {
                Err("Falha ao criar a tarefa agendada de inicialização como administrador.".into())
            } else {
                Err(format!(
                    "Falha ao criar a tarefa agendada de inicialização como administrador: {detail}"
                ))
            }
        }
    }

    pub fn is_autostart_enabled() -> Result<bool, String> {
        Ok(has_task().unwrap_or(false) || has_run_key()?)
    }

    pub fn set_autostart(enabled: bool) -> Result<(), String> {
        if !enabled {
            delete_run_key();
            return delete_task();
        }

        let exe_path = std::env::current_exe()
            .map_err(|e| format!("Não foi possível obter o caminho do executável: {e}"))?;
        let exe_path_str = exe_path.to_string_lossy();

        if crate::settings::load_run_as_admin() {
            create_elevated_task(&exe_path_str)?;
            delete_run_key();
            Ok(())
        } else {
            set_run_key(&exe_path_str)?;
            let _ = delete_task();
            Ok(())
        }
    }

    /// Keeps an already-enabled autostart entry aligned with `run_as_admin`.
    /// Never enables autostart when the user has turned it off.
    pub fn sync_autostart_if_enabled() -> Result<(), String> {
        let task_exists = has_task().unwrap_or(false);
        let run_exists = has_run_key().unwrap_or(false);
        if !task_exists && !run_exists {
            return Ok(());
        }

        let exe_path = std::env::current_exe()
            .map_err(|e| format!("Não foi possível obter o caminho do executável: {e}"))?;
        let exe_path_str = exe_path.to_string_lossy();

        if crate::settings::load_run_as_admin() {
            if super::current_process_elevated() {
                create_elevated_task(&exe_path_str)?;
                if run_exists {
                    delete_run_key();
                    log::info!("autostart: migrated Run key to elevated scheduled task");
                }
            }
        } else if task_exists {
            set_run_key(&exe_path_str)?;
            let _ = delete_task();
            log::info!("autostart: migrated elevated scheduled task back to Run key");
        }

        Ok(())
    }
}

#[cfg(windows)]
pub use autostart::{is_autostart_enabled, set_autostart, sync_autostart_if_enabled};

#[cfg(not(windows))]
pub fn is_autostart_enabled() -> Result<bool, String> {
    Ok(false)
}

#[cfg(not(windows))]
pub fn set_autostart(_enabled: bool) -> Result<(), String> {
    Ok(())
}

#[cfg(not(windows))]
pub fn sync_autostart_if_enabled() -> Result<(), String> {
    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::autostart::{escape_xml, task_xml};

    #[test]
    fn task_xml_escapes_path_and_sets_highest_run_level() {
        let xml = task_xml(r"C:\Program Files\Sonora & Friends\Sonora.exe");
        assert!(xml.contains("<RunLevel>HighestAvailable</RunLevel>"));
        assert!(xml.contains("<LogonTrigger>"));
        assert!(xml.contains("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>"));
        assert!(xml.contains("<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>"));
        assert!(xml.contains("<StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>"));
        assert!(xml.contains("<Arguments>--autostart</Arguments>"));
        assert!(xml.contains(r"C:\Program Files\Sonora &amp; Friends\Sonora.exe"));
        assert_eq!(
            escape_xml("a&b<c>d\"e'f"),
            "a&amp;b&lt;c&gt;d&quot;e&apos;f"
        );
    }
}
