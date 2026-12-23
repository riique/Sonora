//! Recovery of recordings that never reached the history (crash, lost
//! microphone or forced exit), and removal of audio that is no longer needed.
//!
//! A recovery file is deleted only when the user discards or deletes the
//! dictation, or when another copy of its audio is confirmed on disk.
use crate::models::{AppState, HistoryEntry};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

#[derive(Serialize)]
pub struct RecoveryAudio {
    pub id: String,
    pub bytes: u64,
}
fn recovery_dir() -> Result<PathBuf, String> {
    Ok(crate::audio_store::default_directory()
        .ok_or("Armazenamento indisponível")?
        .join("recovery"))
}
fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 180
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}
/// Names of the recovery WAVs (without extension) and of the resolved ones.
fn recovery_index(directory: &Path) -> (Vec<(String, PathBuf, u64)>, HashSet<String>) {
    let mut recordings = vec![];
    let mut resolved = HashSet::new();
    for file in fs::read_dir(directory).into_iter().flatten().flatten() {
        let path = file.path();
        let Some(stem) = path.file_stem().and_then(|stem| stem.to_str()) else {
            continue;
        };
        match path.extension().and_then(|ext| ext.to_str()) {
            Some("completed") => {
                resolved.insert(stem.to_string());
            }
            Some("wav") => {
                let bytes = file.metadata().map_or(0, |meta| meta.len());
                recordings.push((stem.to_string(), path.clone(), bytes));
            }
            _ => {}
        }
    }
    (recordings, resolved)
}
/// Lists interrupted recordings still waiting to be transcribed, newest first.
pub fn list_recovery_audio() -> Vec<RecoveryAudio> {
    let Ok(directory) = recovery_dir() else {
        return vec![];
    };
    list_in(&directory)
}
fn list_in(directory: &Path) -> Vec<RecoveryAudio> {
    let (recordings, resolved) = recovery_index(directory);
    let mut pending: Vec<_> = recordings
        .into_iter()
        .filter(|(id, _, bytes)| safe_id(id) && *bytes > 44 && !resolved.contains(id))
        .map(|(id, _, bytes)| RecoveryAudio { id, bytes })
        .collect();
    pending.sort_by(|a, b| b.id.cmp(&a.id));
    pending
}
/// Called once a dictation is in the history. Its recovery copy goes away when
/// the saved audio is on disk; otherwise it stays as the only copy, marked so
/// it is not offered as interrupted.
pub fn retire_capture(recording: &Path, saved_audio: Option<&str>) {
    let saved = saved_audio
        .is_some_and(|path| fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() > 44));
    if saved {
        if let Err(error) = remove_recording(recording) {
            log::warn!("recovery: could not remove finished copy: {error}");
        }
    } else if let Err(error) =
        crate::storage::atomic_write(&recording.with_extension("completed"), b"history_saved")
    {
        log::warn!("recovery marker: {error}");
    }
}
/// Deletes a recovery recording with its derived files.
pub fn remove_recording(recording: &Path) -> Result<(), String> {
    for file in [
        recording.to_path_buf(),
        recording.with_extension("normalized.wav"),
        recording.with_extension("completed"),
    ] {
        crate::audio_store::remove_if_present(&file)?;
    }
    Ok(())
}
/// Recovery recordings that belong to a history entry (existing or not).
pub fn recovery_files(entry: &HistoryEntry) -> Vec<PathBuf> {
    let Ok(directory) = recovery_dir() else {
        return vec![];
    };
    entry
        .pipeline_runs
        .iter()
        .filter(|run| safe_id(&run.session_id))
        .map(|run| directory.join(format!("recovery-{}.wav", run.session_id)))
        .collect()
}
/// Deletes every audio copy of an entry the user removed.
pub fn remove_entry_audio(entry: &HistoryEntry) -> Result<(), String> {
    let saved = entry
        .audio_path
        .as_deref()
        .and_then(crate::audio_store::locate_saved);
    if let Some(path) = saved {
        // Sonora names its own copies after the entry; never touch other files.
        if path.file_stem().and_then(|stem| stem.to_str()) == Some(entry.id.as_str()) {
            crate::audio_store::remove(&path)?;
        } else {
            log::warn!("maintenance: kept unrecognized audio {}", path.display());
        }
    }
    for recording in recovery_files(entry) {
        remove_recording(&recording)?;
    }
    Ok(())
}

/// What "Liberar espaço" would remove. Nothing here is the only copy of the
/// audio of a dictation still in the history.
#[derive(Debug, Default, Clone, Serialize, PartialEq, Eq)]
pub struct ReclaimableSpace {
    /// Recovery copies whose dictation has its audio saved elsewhere.
    pub duplicate_recordings: usize,
    pub duplicate_bytes: u64,
    /// Dictations deleted in older versions, which only hid them.
    pub deleted_entries: usize,
    /// Recordings of deleted dictations and of cancelled takes.
    pub discarded_recordings: usize,
    pub discarded_bytes: u64,
    /// Files of removed features (offline model, old Insights caches).
    pub leftover_bytes: u64,
    /// Recovery copies kept because they are the only audio of a dictation.
    pub kept_recordings: usize,
}

struct CleanupPlan {
    summary: ReclaimableSpace,
    recordings: Vec<PathBuf>,
    leftovers: Vec<PathBuf>,
}

fn plan_recordings(
    directory: &Path,
    entries: &[(HistoryEntry, bool)],
    has_saved_audio: impl Fn(&HistoryEntry) -> bool,
) -> CleanupPlan {
    let mut owners: HashMap<&str, (&HistoryEntry, bool)> = HashMap::new();
    for (entry, active) in entries {
        for run in &entry.pipeline_runs {
            owners.insert(run.session_id.as_str(), (entry, *active));
        }
    }
    let mut plan = CleanupPlan {
        summary: ReclaimableSpace {
            deleted_entries: entries.iter().filter(|(_, active)| !active).count(),
            ..Default::default()
        },
        recordings: vec![],
        leftovers: vec![],
    };
    let (recordings, resolved) = recovery_index(directory);
    for (stem, path, bytes) in recordings {
        if stem.ends_with(".normalized") {
            continue; // removed together with its recording
        }
        let session = stem.strip_prefix("recovery-").unwrap_or(&stem);
        let cancelled = || {
            resolved.contains(&stem)
                && fs::read(path.with_extension("completed")).is_ok_and(|note| note == b"cancelled")
        };
        let summary = &mut plan.summary;
        match owners.get(session) {
            Some((entry, true)) if has_saved_audio(entry) => {
                summary.duplicate_recordings += 1;
                summary.duplicate_bytes += bytes;
            }
            Some((_, true)) => {
                summary.kept_recordings += 1;
                continue;
            }
            Some((_, false)) => {
                summary.discarded_recordings += 1;
                summary.discarded_bytes += bytes;
            }
            None if cancelled() => {
                summary.discarded_recordings += 1;
                summary.discarded_bytes += bytes;
            }
            // Interrupted, dismissed or of unknown origin: not ours to delete.
            None => continue,
        }
        plan.recordings.push(path);
    }
    plan
}

fn cleanup_plan() -> Result<CleanupPlan, String> {
    let directory = recovery_dir()?;
    let entries = crate::history::all_with_state()?;
    let mut plan = plan_recordings(&directory, &entries, |entry| {
        entry
            .audio_path
            .as_deref()
            .and_then(crate::audio_store::locate_saved)
            .and_then(|path| fs::metadata(path).ok())
            .is_some_and(|meta| meta.len() > 44)
    });
    if let Some(data) = directory.parent().and_then(Path::parent) {
        let model = data.join("models").join("ggml-small.bin");
        plan.summary.leftover_bytes += fs::metadata(&model).map_or(0, |meta| meta.len());
        plan.leftovers.push(model);
        for version in 2..=6 {
            let cache = data.join(format!("voice-insights-buckets-v{version}"));
            for file in fs::read_dir(&cache).into_iter().flatten().flatten() {
                plan.summary.leftover_bytes += file.metadata().map_or(0, |meta| meta.len());
                plan.leftovers.push(file.path());
            }
        }
    }
    Ok(plan)
}

pub fn reclaimable_space() -> Result<ReclaimableSpace, String> {
    Ok(cleanup_plan()?.summary)
}

/// Runs the cleanup the user confirmed and reports what was removed.
pub fn reclaim_space() -> Result<ReclaimableSpace, String> {
    let plan = cleanup_plan()?;
    for recording in &plan.recordings {
        remove_recording(recording)?;
    }
    for leftover in &plan.leftovers {
        crate::audio_store::remove_if_present(leftover)?;
        // Only succeeds once the folder is empty.
        if let Some(folder) = leftover.parent() {
            let _ = fs::remove_dir(folder);
        }
    }
    crate::history::purge_hidden()?;
    Ok(plan.summary)
}

/// Marks every listed recording as resolved without deleting any audio.
pub fn dismiss_all_recovery_audio() -> usize {
    let items = list_recovery_audio();
    for item in &items {
        write_marker(&item.id, b"dismissed");
    }
    items.len()
}
fn write_marker(file_stem: &str, note: &[u8]) {
    if !safe_id(file_stem) {
        return;
    }
    if let Ok(directory) = recovery_dir() {
        let path = directory.join(format!("{file_stem}.completed"));
        if let Err(error) = crate::storage::atomic_write(&path, note) {
            log::warn!("recovery marker: {error}");
        }
    }
}
pub async fn retry_audio(state: &Arc<AppState>, id: String) -> Result<String, String> {
    if !safe_id(&id) {
        return Err("Identificador de áudio inválido".into());
    }
    let lease = state.operations.begin("recovery")?;
    let source = recovery_dir()?.join(format!("{id}.wav"));
    let bytes = fs::read(&source).map_err(|e| e.to_string())?;
    if bytes.len() < 44 {
        return Err("Áudio incompleto".into());
    }
    let rate = u32::from_le_bytes(bytes[24..28].try_into().map_err(|_| "Áudio inválido")?);
    if !(8000..=192000).contains(&rate) {
        return Err("Taxa de áudio inválida".into());
    }
    let pcm = crate::capture_spool::read_pcm(&source)?;
    let pcm = crate::audio::resample(&pcm, rate, crate::audio::TARGET_SAMPLE_RATE);
    let path = source.with_extension("normalized.wav");
    crate::storage::replace_without_backup(&path, &crate::audio::create_wav_buffer(&pcm))?;
    let outcome = tokio::select! { biased;
        _ = lease.cancelled() => Err("Recuperação cancelada; áudio preservado".into()),
        result = crate::audio::transcribe_file_path_inner(state, path.to_string_lossy().into_owned()) => result,
    };
    let _ = crate::audio_store::remove_if_present(&path);
    let done = outcome?;
    retire_capture(&source, done.audio_path.as_deref());
    Ok(done.text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, session: &str) -> HistoryEntry {
        let mut entry: HistoryEntry = serde_json::from_value(serde_json::json!({
            "id": id, "date": "2026-10-07 10:00", "words": 1, "engine": "x", "text": "oi"
        }))
        .unwrap();
        entry.pipeline_runs = vec![crate::pipeline_run::PipelineRun {
            session_id: session.into(),
            ..Default::default()
        }];
        entry
    }

    #[test]
    fn cleanup_never_selects_the_only_copy_of_a_dictation() {
        let dir = std::env::temp_dir().join(format!("sonora-cleanup-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let recording = |session: &str, marker: Option<&[u8]>| {
            let path = dir.join(format!("recovery-{session}.wav"));
            fs::write(&path, [0u8; 100]).unwrap();
            if let Some(marker) = marker {
                fs::write(path.with_extension("completed"), marker).unwrap();
            }
            path
        };
        let duplicate = recording("saved", Some(b"history_saved"));
        recording("only-copy", Some(b"history_saved"));
        let deleted = recording("deleted", Some(b"history_saved"));
        let cancelled = recording("cancelled", Some(b"cancelled"));
        recording("dismissed", Some(b"dismissed"));
        recording("unknown", Some(b"history_saved"));
        recording("interrupted", None);
        let entries = vec![
            (entry("1", "saved"), true),
            (entry("2", "only-copy"), true),
            (entry("3", "deleted"), false),
        ];
        let mut plan = plan_recordings(&dir, &entries, |entry| entry.id == "1");
        plan.recordings.sort();
        let mut expected = vec![duplicate.clone(), deleted, cancelled];
        expected.sort();
        assert_eq!(plan.recordings, expected);
        assert_eq!(plan.summary.kept_recordings, 1);
        assert_eq!(plan.summary.deleted_entries, 1);
        assert_eq!(plan.summary.discarded_bytes, 200);
        let pending = list_in(&dir);
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].id, "recovery-interrupted");

        // The copy survives unless the saved audio is really on disk.
        retire_capture(&duplicate, Some("Z:/missing.wav"));
        assert!(duplicate.exists());
        let saved = dir.join("1.saved");
        fs::write(&saved, [0u8; 100]).unwrap();
        retire_capture(&duplicate, saved.to_str());
        assert!(!duplicate.exists() && !duplicate.with_extension("completed").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
