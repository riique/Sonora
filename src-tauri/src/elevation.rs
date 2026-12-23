//! Windows integrity-level helpers.
//!
//! User Interface Privilege Isolation (UIPI) silently drops synthetic input
//! (`SendInput`) sent from a process to a window owned by a process with a
//! higher integrity level. When the user dictates into an app running "as
//! administrator", our simulated `Ctrl+V` never arrives. The only reliable
//! fix is for Sonora itself to run elevated, so this module detects the
//! mismatch and can relaunch the app with the `runas` verb.

/// Argument passed to the elevated child so it waits for the parent to
/// release the single-instance mutex instead of exiting immediately. Carries
/// the launch time: the updater restarts Sonora with the arguments it had, and
/// a stale one must not stop the new version from elevating itself.
const ELEVATED_RELAUNCH_ARG: &str = "--elevated-relaunch";
const RELAUNCH_FRESH_SECS: u64 = 120;

fn now_secs() -> u64 {
    crate::pipeline_run::epoch_ms() / 1000
}

fn is_fresh_relaunch(mut args: impl Iterator<Item = String>, now: u64) -> bool {
    args.any(|arg| {
        arg.strip_prefix(ELEVATED_RELAUNCH_ARG)
            .and_then(|rest| rest.strip_prefix('='))
            .and_then(|time| time.parse::<u64>().ok())
            .is_some_and(|time| now.abs_diff(time) <= RELAUNCH_FRESH_SECS)
    })
}

/// Whether this process was just started by [`restart_elevated`].
pub fn just_relaunched() -> bool {
    is_fresh_relaunch(std::env::args(), now_secs())
}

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
        let mut args = vec![format!(
            "{}={}",
            super::ELEVATED_RELAUNCH_ARG,
            super::now_secs()
        )];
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

/// The elevated logon task must not run a program that a non-elevated process
/// can replace, and the per-user install folder is writable by the user. The
/// task therefore runs a copy kept in Program Files, refreshed only by an
/// instance the user elevated.
#[cfg(windows)]
mod protected {
    use std::os::windows::{ffi::OsStringExt, fs::OpenOptionsExt, io::AsRawHandle};
    use std::path::{Path, PathBuf};
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            GetFinalPathNameByHandleW, MoveFileExW, FILE_SHARE_READ, MOVEFILE_DELAY_UNTIL_REBOOT,
            VOLUME_NAME_NT,
        },
        System::{
            Com::CoTaskMemFree, LibraryLoader::GetModuleHandleW, ProcessStatus::GetMappedFileNameW,
            SystemInformation::GetSystemDirectoryW, Threading::GetCurrentProcess,
        },
        UI::Shell::{FOLDERID_ProgramFiles, SHGetKnownFolderPath, KF_FLAG_DEFAULT},
    };

    const FOLDER: &str = "Sonora Autostart";
    const SOURCE_FILE: &str = "installed-at.txt";

    /// Asked to Windows directly: environment variables can be changed by the user.
    fn program_files() -> Result<PathBuf, String> {
        unsafe {
            let raw = SHGetKnownFolderPath(&FOLDERID_ProgramFiles, KF_FLAG_DEFAULT, None)
                .map_err(|e| e.to_string())?;
            let path = std::ffi::OsString::from_wide(raw.as_wide()).into();
            CoTaskMemFree(Some(raw.0.cast()));
            Ok(path)
        }
    }

    /// Full path of a Windows tool, never resolved through `PATH` or the
    /// application folder.
    pub fn system_tool(name: &str) -> PathBuf {
        let mut buffer = [0_u16; 260];
        let length = unsafe { GetSystemDirectoryW(Some(&mut buffer)) } as usize;
        PathBuf::from(std::ffi::OsString::from_wide(
            &buffer[..length.min(buffer.len())],
        ))
        .join(name)
    }

    pub fn folder() -> Result<PathBuf, String> {
        Ok(program_files()?.join(FOLDER))
    }

    fn is_inside(path: &Path, folder: &Path) -> bool {
        let normalize = |path: &Path| {
            path.to_string_lossy()
                .trim_start_matches(r"\\?\")
                .to_lowercase()
        };
        Path::new(&normalize(path)).starts_with(normalize(folder))
    }

    /// Reads the program this process is running. Renaming the running file
    /// and planting another in its place is detected, and the open handle
    /// keeps the file from being swapped while it is read.
    pub fn own_image() -> Result<Vec<u8>, String> {
        use std::io::Read;
        let path = std::env::current_exe().map_err(|e| e.to_string())?;
        let mut file = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ.0)
            .open(&path)
            .map_err(|e| e.to_string())?;
        let mut opened = vec![0_u16; 32_768];
        let mut running = vec![0_u16; 32_768];
        let (opened_len, running_len) = unsafe {
            let module = GetModuleHandleW(None).map_err(|e| e.to_string())?;
            (
                GetFinalPathNameByHandleW(HANDLE(file.as_raw_handle()), &mut opened, VOLUME_NAME_NT)
                    as usize,
                GetMappedFileNameW(GetCurrentProcess(), module.0, &mut running) as usize,
            )
        };
        let text = |buffer: &[u16], length: usize| {
            String::from_utf16_lossy(&buffer[..length.min(buffer.len())]).to_lowercase()
        };
        if opened_len == 0 || text(&opened, opened_len) != text(&running, running_len) {
            return Err("O executável do Sonora mudou enquanto ele estava aberto. Feche e abra o Sonora de novo.".into());
        }
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        Ok(bytes)
    }

    /// Installs (or refreshes) the protected copy and returns its path.
    pub fn install_copy() -> Result<PathBuf, String> {
        let current = std::env::current_exe().map_err(|e| e.to_string())?;
        if is_inside(&current, &program_files()?) {
            return Ok(current);
        }
        let bytes = own_image()?;
        let folder = folder()?;
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let target = folder.join("sonora.exe");
        if std::fs::read(&target).ok().as_deref() != Some(bytes.as_slice()) {
            let fresh = folder.join("sonora.new.exe");
            std::fs::write(&fresh, &bytes).map_err(|e| e.to_string())?;
            if std::fs::rename(&fresh, &target).is_err() {
                // A copy that is still closing can be renamed, not replaced.
                let old = folder.join(format!("sonora.old-{}.exe", super::now_secs()));
                std::fs::rename(&target, &old).map_err(|e| e.to_string())?;
                std::fs::rename(&fresh, &target).map_err(|e| e.to_string())?;
                delete_at_reboot(&old);
            }
        }
        std::fs::write(
            folder.join(SOURCE_FILE),
            current.to_string_lossy().as_bytes(),
        )
        .map_err(|e| e.to_string())?;
        Ok(target)
    }

    fn delete_at_reboot(path: &Path) {
        let path = windows::core::HSTRING::from(path.as_os_str());
        let _ = unsafe { MoveFileExW(&path, None, MOVEFILE_DELAY_UNTIL_REBOOT) };
    }

    /// Removes the protected copy; a running one goes away at the next reboot.
    pub fn remove_copy() {
        let Ok(folder) = folder() else { return };
        for file in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
            if std::fs::remove_file(file.path()).is_err() {
                delete_at_reboot(&file.path());
            }
        }
        if std::fs::remove_dir(&folder).is_err() && folder.exists() {
            delete_at_reboot(&folder);
        }
    }

    /// The installation the protected copy came from; `None` when this process
    /// is not that copy.
    pub fn source_of_running_copy() -> Option<PathBuf> {
        let current = std::env::current_exe().ok()?;
        let folder = folder().ok()?;
        if !is_inside(&current, &folder) {
            return None;
        }
        let source = std::fs::read_to_string(folder.join(SOURCE_FILE)).ok()?;
        Some(PathBuf::from(source.trim()))
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn own_image_is_the_running_program() {
            let bytes = own_image().unwrap();
            assert_eq!(&bytes[..2], b"MZ");
            assert_eq!(
                bytes.len() as u64,
                std::fs::metadata(std::env::current_exe().unwrap())
                    .unwrap()
                    .len()
            );
        }

        #[test]
        fn protected_locations_come_from_windows() {
            let folder = folder().unwrap();
            assert!(folder.is_absolute() && folder.ends_with(FOLDER));
            assert!(system_tool("schtasks.exe").is_file());
            assert!(is_inside(&folder.join("sonora.exe"), &folder));
            assert!(!is_inside(
                &folder
                    .with_file_name("Sonora Autostart Falso")
                    .join("a.exe"),
                &folder
            ));
        }
    }
}

/// The scheduled copy outlives an uninstall. When the installation it came
/// from is gone, removes the task and the copy; the caller must then exit.
#[cfg(windows)]
pub fn retire_orphaned_copy() -> bool {
    match protected::source_of_running_copy() {
        Some(source) if current_process_elevated() && !source.exists() => {
            log::info!("autostart: installation removed, retiring the scheduled copy");
            if let Err(error) = autostart::delete_task() {
                log::warn!("autostart: {error}");
            }
            protected::remove_copy();
            true
        }
        _ => false,
    }
}

#[cfg(not(windows))]
pub fn retire_orphaned_copy() -> bool {
    false
}

#[cfg(windows)]
mod autostart {
    use super::protected;
    use std::os::windows::process::CommandExt;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const RUN_KEY: &str = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const VALUE_NAME: &str = "Sonora";
    const TASK_NAME: &str = "Sonora";

    fn hidden_command(program: &str, args: &[&str]) -> std::process::Command {
        let mut cmd = std::process::Command::new(protected::system_tool(program));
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
        let output = hidden_command("reg.exe", &["query", RUN_KEY, "/v", VALUE_NAME])
            .output()
            .map_err(|e| e.to_string())?;
        Ok(output.status.success())
    }

    fn delete_run_key() {
        let _ = hidden_command("reg.exe", &["delete", RUN_KEY, "/v", VALUE_NAME, "/f"]).output();
    }

    fn set_run_key(exe_path: &str) -> Result<(), String> {
        let val = format!("\"{exe_path}\" --autostart");
        let status = hidden_command(
            "reg.exe",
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
        let output = hidden_command("schtasks.exe", &["/Query", "/TN", TASK_NAME])
            .output()
            .map_err(|e| e.to_string())?;
        Ok(output.status.success())
    }

    pub(super) fn delete_task() -> Result<(), String> {
        if !has_task().unwrap_or(false) {
            return Ok(());
        }
        let status = hidden_command("schtasks.exe", &["/Delete", "/TN", TASK_NAME, "/F"])
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err("Falha ao remover a tarefa agendada de inicialização. Abra o Sonora como administrador e tente de novo.".into())
        }
    }

    fn create_elevated_task() -> Result<(), String> {
        if !super::current_process_elevated() {
            return Err(
                "Abra o Sonora como administrador para configurar a inicialização direta sem aviso do Windows."
                    .into(),
            );
        }
        let exe_path = protected::install_copy()?;
        // Next to the copy, not in %TEMP%: another process must not be able to
        // change what the elevated task will run.
        let folder = protected::folder()?;
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let xml_path = folder.join("autostart.xml");
        let xml_bytes = encode_utf16le_bom(&task_xml(&exe_path.to_string_lossy()));
        std::fs::write(&xml_path, xml_bytes).map_err(|e| e.to_string())?;
        let xml_path_str = xml_path.to_string_lossy().into_owned();
        let output = hidden_command(
            "schtasks.exe",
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

    /// The program the user installed, also when running the protected copy.
    fn installed_exe() -> Result<String, String> {
        let exe = match protected::source_of_running_copy().filter(|source| source.is_file()) {
            Some(source) => source,
            None => std::env::current_exe()
                .map_err(|e| format!("Não foi possível obter o caminho do executável: {e}"))?,
        };
        Ok(exe.to_string_lossy().into_owned())
    }

    fn remove_elevated_start() -> Result<(), String> {
        delete_task()?;
        if super::current_process_elevated() {
            protected::remove_copy();
        }
        Ok(())
    }

    pub fn set_autostart(enabled: bool) -> Result<(), String> {
        if !enabled {
            delete_run_key();
            return remove_elevated_start();
        }
        if crate::settings::load_run_as_admin() {
            create_elevated_task()?;
            delete_run_key();
            Ok(())
        } else {
            set_run_key(&installed_exe()?)?;
            remove_elevated_start()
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

        if crate::settings::load_run_as_admin() {
            if super::current_process_elevated() {
                create_elevated_task()?;
                if run_exists {
                    delete_run_key();
                    log::info!("autostart: migrated Run key to elevated scheduled task");
                }
            }
        } else if task_exists {
            set_run_key(&installed_exe()?)?;
            remove_elevated_start()?;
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

#[cfg(test)]
mod relaunch_tests {
    use super::*;

    #[test]
    fn stale_relaunch_argument_from_the_updater_is_ignored() {
        let args = |value: &str| vec!["sonora.exe".to_string(), value.to_string()].into_iter();
        assert!(is_fresh_relaunch(args("--elevated-relaunch=1000"), 1005));
        assert!(!is_fresh_relaunch(args("--elevated-relaunch=1000"), 90_000));
        assert!(!is_fresh_relaunch(args("--elevated-relaunch"), 1005));
        assert!(!is_fresh_relaunch(args("--autostart"), 1005));
    }
}
