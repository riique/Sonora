use crate::audio::{cancel_capture, start_capture, stop_capture, CaptureEnd};
use crate::models::{
    event_names, RecordingPhase, RecordingStatus, RecordingToggle, SharedState, ShortcutConfig,
};
use parking_lot::Mutex;
use std::sync::atomic::Ordering;
use std::{fs, path::PathBuf, sync::OnceLock};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

static SHORTCUTS_PATH: OnceLock<PathBuf> = OnceLock::new();
static SHORTCUTS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

/// Errors that may occur while (un)registering global shortcuts.
#[derive(Debug, thiserror::Error)]
pub enum ShortcutError {
    #[error("failed to register shortcut {shortcut}: {source}")]
    Register {
        shortcut: String,
        #[source]
        source: tauri_plugin_global_shortcut::Error,
    },
    #[error("failed to unregister all shortcuts: {0}")]
    UnregisterAll(tauri_plugin_global_shortcut::Error),
}

/* ----------------------------- Persistence ----------------------------- */

/// Called once during setup with the resolved `shortcuts.json` path.
pub fn init_store(file: PathBuf) {
    let _ = SHORTCUTS_PATH.set(file);
    let _ = SHORTCUTS_LOCK.set(Mutex::new(()));
}

/// Loads the persisted shortcut config, falling back to the defaults when the
/// file is missing or unparsable.
pub fn load_store() -> ShortcutConfig {
    let Some(lock) = SHORTCUTS_LOCK.get() else {
        return ShortcutConfig::default();
    };
    let _guard = lock.lock();
    let Some(file) = SHORTCUTS_PATH.get() else {
        return ShortcutConfig::default();
    };
    match fs::read_to_string(file) {
        Ok(contents) if !contents.trim().is_empty() => {
            serde_json::from_str(&contents).unwrap_or_default()
        }
        _ => ShortcutConfig::default(),
    }
}

/// Persists `cfg` to disk. Failures are logged, not propagated.
pub fn save_store(cfg: &ShortcutConfig) -> Result<(), String> {
    let _guard = SHORTCUTS_LOCK.get_or_init(|| Mutex::new(())).lock();
    let file = SHORTCUTS_PATH
        .get()
        .ok_or("Diretório de atalhos indisponível")?;
    crate::storage::write_json(file, cfg)
}

/// Waits until the stream has delivered real (non-zero) audio, so the gadget
/// only shows the recording cue once speech is actually captured. Wireless
/// headsets output exact silence while their mic path wakes up. Bounded by
/// [`crate::mic_ready::SIGNAL_WAIT`] because a hardware noise gate also outputs
/// zeros in a quiet room, and abandoned as soon as the user stops or cancels.
fn wait_for_first_signal(
    state: &SharedState,
    generation: u64,
    health: &crate::mic_ready::StreamHealth,
) {
    let started = std::time::Instant::now();
    loop {
        if let Some(signal_ms) = health.first_signal_ms() {
            log::info!(
                "capture: audio signal after {}ms of stream life (waited {}ms)",
                signal_ms,
                started.elapsed().as_millis()
            );
            return;
        }
        let status = state.recording_status();
        if status.generation != generation || status.phase != RecordingPhase::Starting {
            return;
        }
        if started.elapsed() >= crate::mic_ready::SIGNAL_WAIT {
            log::info!(
                "capture: no audio signal after {}ms; showing recording cue anyway",
                started.elapsed().as_millis()
            );
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

/// Core toggle logic shared by the IPC command path and the global
/// `<Ctrl+B>` shortcut handler.
///
/// Returns the requested recording flag immediately so callers on the main
/// thread (the global-shortcut callback) are never blocked. The
/// `recording-started` event is emitted only after CPAL confirms that the input
/// stream is running, so the UI is a reliable cue that speech is being captured.
///
/// **All blocking work** (CPAL device acquisition, stream playback) is
/// dispatched to a background `std::thread::spawn` so the Tauri event loop
/// stays responsive. If the background work fails, the recording state is
/// reverted and a `recording-cancelled` event is emitted.
pub fn handle_toggle(app: &AppHandle, state: &SharedState) -> bool {
    match state.toggle_recording_lifecycle() {
        RecordingToggle::Start(status) => {
            log::info!(
                "shortcut: start recording generation={} session={}",
                status.generation,
                status.session_id.as_deref().unwrap_or("-")
            );
            // Seed the session from the foreground application's monitor. The
            // native watcher keeps following focus for the entire visible flow.
            crate::begin_gadget_session(app, state);
            if let Err(e) = app.emit(event_names::RECORDING_INITIALIZING, &status) {
                log::warn!(
                    "failed to emit {}: {}",
                    event_names::RECORDING_INITIALIZING,
                    e
                );
            }
            // Heavy work (CPAL device open) runs off the main
            // thread to prevent AppHang when drivers stall.
            let app_bg = app.clone();
            let state_bg = state.clone();
            let generation = status.generation;
            let session_id = status.session_id.clone().unwrap_or_default();
            std::thread::spawn(move || {
                let start_requested_at = std::time::Instant::now();

                let capture_result =
                    start_capture(&state_bg, generation, &session_id, start_requested_at);

                match capture_result {
                    Ok(health) => {
                        // The cue must mean "your voice is being captured":
                        // stay in `Starting` until the device delivers audio.
                        wait_for_first_signal(&state_bg, generation, &health);
                        let Some((accepted, ready_status)) =
                            state_bg.recording_capture_ready(generation)
                        else {
                            log::warn!(
                                "shortcut: capture ready for stale generation={}",
                                generation
                            );
                            return;
                        };
                        if !accepted {
                            log::info!(
                                "shortcut: capture became ready after stop/cancel generation={}; stop path owns cleanup",
                                generation
                            );
                            // A cancel during start could not finish while the
                            // start worker was pending; complete it now.
                            if ready_status.phase == RecordingPhase::Cancelling {
                                let idle = state_bg.finish_recording_cancel(generation);
                                if idle.phase == RecordingPhase::Idle {
                                    state_bg.capture_lease.lock().take();
                                    if let Err(error) =
                                        app_bg.emit(event_names::RECORDING_IDLE, &idle)
                                    {
                                        log::warn!(
                                            "failed to emit {}: {}",
                                            event_names::RECORDING_IDLE,
                                            error
                                        );
                                    }
                                }
                            }
                            return;
                        }

                        state_bg.mark_recording_start();
                        crate::transcription::prewarm_provider_connection(&state_bg);
                        if let Err(e) = app_bg.emit(event_names::RECORDING_STARTED, &ready_status) {
                            log::warn!("failed to emit {}: {}", event_names::RECORDING_STARTED, e);
                        }
                        crate::audio::spawn_audio_level_emitter(app_bg.clone(), state_bg.clone());
                        log::info!(
                            "shortcut: live audio-level emitter started for gadget waveform"
                        );
                        log::info!(
                            "shortcut: capture ready in {}ms",
                            start_requested_at.elapsed().as_millis()
                        );
                    }
                    Err(e) => {
                        let superseded = matches!(e, crate::audio::AudioError::Superseded);
                        if superseded {
                            log::info!(
                                "shortcut: capture start superseded generation={}",
                                generation
                            );
                        } else {
                            log::error!("shortcut: failed to start capture: {}", e);
                        }
                        state_bg.clear_recording_start();
                        let failed_status = state_bg.recording_capture_failed(generation);
                        cancel_capture(&state_bg, CaptureEnd::Discard);
                        if failed_status
                            .as_ref()
                            .is_some_and(|status| status.phase == RecordingPhase::Idle)
                        {
                            state_bg.capture_lease.lock().take();
                        }
                        if let Some(failed_status) = failed_status
                            .filter(|status| status.phase == RecordingPhase::Idle && !superseded)
                        {
                            if let Err(ee) =
                                app_bg.emit(event_names::RECORDING_CANCELLED, &failed_status)
                            {
                                log::warn!(
                                    "failed to emit {}: {}",
                                    event_names::RECORDING_CANCELLED,
                                    ee
                                );
                            }
                            // Shown after the lifecycle events, which reset the gadget.
                            let _ = app_bg.emit("capture-error", e.to_string());
                        }
                    }
                }
            });
            true
        }
        RecordingToggle::Stop(status) => {
            finish_recording(app, state, status);
            false
        }
        RecordingToggle::Busy(status) => {
            log::warn!(
                "shortcut: toggle ignored while lifecycle is busy generation={} revision={} phase={:?}",
                status.generation,
                status.revision,
                status.phase
            );
            status.recording
        }
    }
}

/// Transcribes what was recorded so far. Does nothing when not recording.
pub fn handle_stop(app: &AppHandle, state: &SharedState) {
    if let Some(status) = state.request_recording_stop() {
        finish_recording(app, state, status);
    }
}

/// Runs the stop half of the lifecycle: transcription, delivery and idle.
fn finish_recording(app: &AppHandle, state: &SharedState, status: RecordingStatus) {
    log::info!(
        "shortcut: stop recording generation={} session={}",
        status.generation,
        status.session_id.as_deref().unwrap_or("-")
    );
    state.clear_recording_start();
    // A global shortcut does not activate Sonora, so this captures the
    // exact app/window where the user requested stop. Delivery remains
    // tied to this HWND even when it lives on another monitor.
    let delivery_target = crate::context::capture_foreground_target();
    if let Err(e) = app.emit(event_names::RECORDING_STOPPED, &status) {
        log::warn!("failed to emit {}: {}", event_names::RECORDING_STOPPED, e);
    }
    let state_clone = state.clone();
    let app_clone = app.clone();
    let generation = status.generation;
    tauri::async_runtime::spawn(async move {
        while state_clone.recording_capture_start_pending(generation) {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        let lease = state_clone.capture_lease.lock().take();
        if let Some(lease) = lease {
            tokio::select! { biased;
                _ = lease.cancelled() => { cancel_capture(&state_clone, CaptureEnd::Preserve); let _ = app_clone.emit("operation-cancelled", lease.id); }
                _ = stop_capture(&state_clone, delivery_target) => {}
            }
        }

        let finished = state_clone.finish_recording_stop(generation);
        if let Err(error) = app_clone.emit(event_names::RECORDING_IDLE, &finished) {
            log::warn!("failed to emit {}: {}", event_names::RECORDING_IDLE, error);
        }
        log::info!(
            "shortcut: recording lifecycle finished generation={} revision={} phase={:?}",
            finished.generation,
            finished.revision,
            finished.phase
        );
    });
}

/// Ends a recording whose microphone or disk failed. The audio is kept and
/// offered in "Gravações interrompidas".
pub fn handle_capture_fault(app: &AppHandle, state: &SharedState, error: &str) {
    log::error!("capture: interrupted: {error}");
    if end_recording(app, state, CaptureEnd::Preserve) {
        let _ = app.emit("capture-error", error);
    }
}

/// Core cancel logic shared by the IPC command path and the global
/// `<Ctrl+Q>` panic shortcut handler. Forces the recording flag to
/// false, tears down the stream, discards the buffer without
/// producing any WAV output and emits the `recording-cancelled`
/// event so the UI resets the timer to 00:00.
pub fn handle_cancel(app: &AppHandle, state: &SharedState) {
    end_recording(app, state, CaptureEnd::Discard);
}

/// Returns whether a recording was ended by this call.
fn end_recording(app: &AppHandle, state: &SharedState, end: CaptureEnd) -> bool {
    if state
        .operations
        .status()
        .is_some_and(|job| !job.cancellable())
    {
        return false;
    }
    state.operations.cancel();
    if state
        .operations
        .status()
        .is_some_and(|job| job.kind == "mic-test")
    {
        state.test_stream.lock().take();
        state.test_lease.lock().take();
        return false;
    }
    if state.recording_status().phase == RecordingPhase::Stopping {
        return false;
    }

    let status = state.request_recording_cancel();
    if status.phase != RecordingPhase::Cancelling {
        log::info!(
            "shortcut: cancel ignored generation={} phase={:?}",
            status.generation,
            status.phase
        );
        return false;
    }
    state.clear_recording_start();

    cancel_capture(state, end);

    log::info!(
        "shortcut: cancel recording generation={} session={}",
        status.generation,
        status.session_id.as_deref().unwrap_or("-")
    );

    if let Err(e) = app.emit(event_names::RECORDING_CANCELLED, &status) {
        log::warn!("failed to emit {}: {}", event_names::RECORDING_CANCELLED, e);
    }
    let idle = state.finish_recording_cancel(status.generation);
    if idle.phase == RecordingPhase::Idle {
        state.capture_lease.lock().take();
    }
    if idle.phase == RecordingPhase::Idle {
        if let Err(error) = app.emit(event_names::RECORDING_IDLE, &idle) {
            log::warn!("failed to emit {}: {}", event_names::RECORDING_IDLE, error);
        }
    }
    true
}

fn recording_active(state: &SharedState) -> bool {
    matches!(
        state.recording_status().phase,
        RecordingPhase::Starting | RecordingPhase::Recording
    )
}

/// Applies a key transition of a recording shortcut. Toggle mode reacts to
/// presses only; hold-to-talk starts on press and stops on release. Key
/// auto-repeat sends extra presses while held, so hold mode ignores presses
/// while a recording is already running.
fn on_record_key(app: &AppHandle, state: &SharedState, pressed: bool, command: bool) {
    let hold = state.shortcuts.read().hold_to_talk;
    if command {
        state.command_key_down.store(pressed, Ordering::Release);
    }
    let active = recording_active(state);
    let should_toggle = match (hold, pressed) {
        (false, true) => true,
        (false, false) => false,
        (true, true) => !active,
        (true, false) => active,
    };
    if !should_toggle {
        return;
    }
    if command && !active {
        start_voice_command(app, state);
    } else {
        handle_toggle(app, state);
    }
}

/// Copies the current selection (restoring the user's clipboard afterwards),
/// then starts a recording whose transcript is treated as an instruction.
fn start_voice_command(app: &AppHandle, state: &SharedState) {
    // Reading the selection takes a moment; a second press must not stack.
    if state.command_starting.swap(true, Ordering::AcqRel) {
        return;
    }
    let app = app.clone();
    let state = state.clone();
    std::thread::spawn(move || {
        let selection = capture_selection();
        log::info!(
            "shortcut: voice command started (selection: {} chars)",
            selection.as_ref().map_or(0, |text| text.chars().count())
        );
        *state.command_request.lock() = Some(crate::models::CommandRequest { selection });
        let main_app = app.clone();
        let main_state = state.clone();
        if app
            .run_on_main_thread(move || {
                main_state.command_starting.store(false, Ordering::Release);
                // In hold mode a quick tap is already over: starting now would
                // record with no key left to release.
                let released = main_state.shortcuts.read().hold_to_talk
                    && !main_state.command_key_down.load(Ordering::Acquire);
                if released || recording_active(&main_state) {
                    main_state.command_request.lock().take();
                    return;
                }
                if !handle_toggle(&main_app, &main_state) {
                    main_state.command_request.lock().take();
                }
            })
            .is_err()
        {
            state.command_starting.store(false, Ordering::Release);
            state.command_request.lock().take();
        }
    });
}

fn capture_selection() -> Option<String> {
    // Without a full copy of the clipboard, leave it alone and dictate a new text.
    let previous = crate::clipboard_snapshot::Snapshot::take()?;
    let selection = copy_selection();
    previous.restore();
    selection
}

fn copy_selection() -> Option<String> {
    use enigo::{
        Direction::{Click, Press, Release},
        Enigo, Key, Keyboard, Settings,
    };
    let mut clipboard = arboard::Clipboard::new().ok()?;
    clipboard.clear().ok()?;
    let mut enigo = Enigo::new(&Settings::default()).ok()?;
    // The command shortcut is usually still physically held (Ctrl+Shift+B):
    // release Shift/Alt first so the app receives Ctrl+C, not Ctrl+Shift+C.
    let _ = enigo.key(Key::Shift, Release);
    let _ = enigo.key(Key::Alt, Release);
    #[cfg(target_os = "windows")]
    let c_key = Key::C;
    #[cfg(not(target_os = "windows"))]
    let c_key = Key::Unicode('c');
    let _ = enigo.key(Key::Control, Press);
    let copied = enigo.key(c_key, Click);
    let _ = enigo.key(Key::Control, Release);
    copied.ok()?;
    std::thread::sleep(std::time::Duration::from_millis(180));
    clipboard
        .get_text()
        .ok()
        .filter(|text| !text.trim().is_empty())
}

fn register(
    app: &AppHandle,
    shortcut: &str,
    handler: impl Fn(&AppHandle, &SharedState, bool) + Send + Sync + 'static,
) -> Result<(), ShortcutError> {
    app.global_shortcut()
        .on_shortcut(shortcut, move |app, _shortcut, event| {
            let state = app.state::<SharedState>().inner().clone();
            handler(app, &state, event.state == ShortcutState::Pressed);
        })
        .map_err(|source| ShortcutError::Register {
            shortcut: shortcut.to_string(),
            source,
        })
}

fn register_toggle(app: &AppHandle, config: &ShortcutConfig) -> Result<(), ShortcutError> {
    register(app, &config.toggle, |app, state, pressed| {
        on_record_key(app, state, pressed, false)
    })
}

fn register_command(app: &AppHandle, config: &ShortcutConfig) -> Result<(), ShortcutError> {
    match config.command.trim() {
        "" => Ok(()),
        command => register(app, command, |app, state, pressed| {
            on_record_key(app, state, pressed, true)
        }),
    }
}

fn register_cancel(app: &AppHandle, config: &ShortcutConfig) -> Result<(), ShortcutError> {
    register(app, &config.cancel, |app, state, pressed| {
        if pressed {
            handle_cancel(app, state);
        }
    })
}

/// Validates a whole configuration by registering it. The cancel shortcut is
/// released again by [`sync_cancel_shortcut`] while there is nothing to cancel.
fn register_all(app: &AppHandle, config: &ShortcutConfig) -> Result<(), ShortcutError> {
    register_toggle(app, config)?;
    register_command(app, config)?;
    register_cancel(app, config)
}

/// Registers the saved shortcuts at startup. One that is taken by another
/// program does not prevent the others; the failures are shown to the user.
pub fn register_at_startup(app: &AppHandle, state: &SharedState) {
    let config = state.shortcuts.read().clone();
    let failures: Vec<String> = [
        (&config.toggle, register_toggle(app, &config)),
        (&config.command, register_command(app, &config)),
    ]
    .into_iter()
    .filter_map(|(shortcut, result)| {
        let error = result.err()?;
        log::error!("shortcuts: {error}");
        Some(shortcut.clone())
    })
    .collect();
    *state.shortcut_errors.lock() = failures;

    let (app, state_ref) = (app.clone(), std::sync::Arc::downgrade(state));
    state.operations.on_change(move || {
        if let Some(state) = state_ref.upgrade() {
            sync_cancel_shortcut(&app, &state);
        }
    });
}

static CANCEL_SYNC: Mutex<()> = Mutex::new(());

/// Holds the cancel shortcut only while something can be cancelled, so
/// `Ctrl+Q` keeps closing other programs the rest of the time.
///
/// Runs on its own thread: the shortcut plugin keeps its table locked while a
/// shortcut handler runs, and most changes start inside one.
fn sync_cancel_shortcut(app: &AppHandle, state: &SharedState) {
    let (app, state) = (app.clone(), state.clone());
    std::thread::spawn(move || {
        let _serial = CANCEL_SYNC.lock();
        // Decided here, not by the caller, so the last change always wins.
        let wanted = state
            .operations
            .status()
            .is_some_and(|job| job.cancellable());
        let config = state.shortcuts.read().clone();
        let held = app.global_shortcut().is_registered(config.cancel.as_str());
        let result = match (wanted, held) {
            (true, false) => register_cancel(&app, &config).map_err(|error| error.to_string()),
            (false, true) => app
                .global_shortcut()
                .unregister(config.cancel.as_str())
                .map_err(|error| error.to_string()),
            _ => Ok(()),
        };
        if let Err(error) = result {
            log::warn!("shortcuts: cancel shortcut: {error}");
        }
    });
}

/// Rebinds the recording shortcuts at runtime: clears all current
/// registrations, registers the requested combinations, and on success updates
/// the in-memory state and persists to disk. If the new combination is invalid
/// or unavailable, the previous binding is restored and an error is returned so
/// the user keeps a working shortcut.
pub fn apply_new(
    app: &AppHandle,
    state: &SharedState,
    requested: ShortcutConfig,
) -> Result<ShortcutConfig, String> {
    let cfg = ShortcutConfig {
        toggle: requested.toggle.trim().to_string(),
        cancel: requested.cancel.trim().to_string(),
        command: requested.command.trim().to_string(),
        hold_to_talk: requested.hold_to_talk,
    };

    if cfg.toggle.is_empty() || cfg.cancel.is_empty() {
        return Err("os atalhos não podem ficar vazios".to_string());
    }
    let distinct = [&cfg.toggle, &cfg.cancel, &cfg.command]
        .iter()
        .filter(|value| !value.is_empty())
        .map(|value| value.to_ascii_lowercase())
        .collect::<std::collections::HashSet<_>>()
        .len();
    let expected = if cfg.command.is_empty() { 2 } else { 3 };
    if distinct != expected {
        return Err("cada atalho precisa ser diferente dos outros".to_string());
    }

    // Whatever happens below, leave the cancel shortcut in the right state.
    struct SyncOnExit<'a>(&'a AppHandle, &'a SharedState);
    impl Drop for SyncOnExit<'_> {
        fn drop(&mut self) {
            sync_cancel_shortcut(self.0, self.1);
        }
    }
    let _sync = SyncOnExit(app, state);
    let _serial = CANCEL_SYNC.lock();

    // Start from a clean slate so the previous combinations are released.
    let _ = app.global_shortcut().unregister_all();

    match register_all(app, &cfg) {
        Ok(()) => {
            if let Err(error) = save_store(&cfg) {
                let previous = state.shortcuts.read().clone();
                let _ = app.global_shortcut().unregister_all();
                register_all(app, &previous)
                    .map_err(|restore| format!("{error}; falha ao restaurar atalhos: {restore}"))?;
                return Err(error);
            }
            *state.shortcuts.write() = cfg.clone();
            state.shortcut_errors.lock().clear();
            log::info!(
                "shortcuts: rebound to {} / {} / {}",
                cfg.toggle,
                cfg.cancel,
                cfg.command
            );
            Ok(cfg)
        }
        Err(e) => {
            // Restore the previous, known-good binding.
            let prev = state.shortcuts.read().clone();
            let _ = app.global_shortcut().unregister_all();
            let _ = register_all(app, &prev);
            Err(format!(
                "não foi possível registrar esse atalho (pode estar em uso por outro app): {}",
                e
            ))
        }
    }
}
