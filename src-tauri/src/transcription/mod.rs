//! Transcription orchestration: the product mode, the Whisper backup,
//! history entry helpers and telemetry. Capture/WAV/clipboard live in `audio.rs`.

pub mod legacy;
pub mod modes;
pub mod pipeline;
pub mod telemetry;

pub use crate::pipeline_run::PipelineRun;
pub use legacy::transcribe_whisper_fallback_via_openrouter;
pub use modes::{mode_failed_history, mode_result_to_history, run_product_mode_with_duration};
pub use pipeline::{emit_saved, update_failed_entry};

/// Warms the HTTPS connection to the active transcription provider while the
/// user is still speaking, so stopping the recording goes straight to upload.
pub fn prewarm_provider_connection(state: &crate::models::AppState) {
    let provider = state.transcription_pipelines.read().fast_accurate.provider;
    tauri::async_runtime::spawn(async move {
        let started = std::time::Instant::now();
        match provider {
            crate::pipeline_contract::TranscriptionProvider::AssemblyAi => {
                crate::assemblyai::warm_connection().await
            }
            crate::pipeline_contract::TranscriptionProvider::OpenRouter => {
                crate::openrouter::warm_connection().await
            }
            crate::pipeline_contract::TranscriptionProvider::ElevenLabs => {
                crate::elevenlabs::warm_connection().await
            }
        }
        log::debug!(
            "transcription: {:?} connection warmed in {}ms",
            provider,
            started.elapsed().as_millis()
        );
    });
}

const KNOWN_TRANSCRIPTION_ARTIFACTS: &[&str] = &["Legenda por Sônia Ruberti"];

/// Removes deterministic phrases hallucinated by transcription engines before
/// the text is persisted, emitted to the UI, copied or pasted.
pub fn remove_known_transcription_artifacts(text: &str) -> String {
    let mut cleaned = strip_special_tokens(text);
    for artifact in KNOWN_TRANSCRIPTION_ARTIFACTS {
        cleaned = cleaned.replace(artifact, "");
    }

    cleaned = cleaned
        .lines()
        .map(|line| strip_speaker_label(line.trim()).trim().to_string())
        .collect::<Vec<_>>()
        .join("\n");

    while cleaned.contains("  ") {
        cleaned = cleaned.replace("  ", " ");
    }

    cleaned.trim().to_string()
}

/// Removes model control tokens such as `<|speaker:0|>`, `<|en|>` or
/// `<|endoftext|>` that some STT models (Fish Audio, Whisper variants) leak
/// into the transcript.
fn strip_special_tokens(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("<|") {
        let after = &rest[start + 2..];
        match after.find("|>") {
            Some(end) if end <= 64 && !after[..end].contains('\n') => {
                out.push_str(&rest[..start]);
                out.push(' ');
                rest = &after[end + 2..];
            }
            _ => {
                out.push_str(&rest[..start + 2]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

const SPEAKER_WORDS: &[&str] = &["speaker", "locutor", "falante", "orador"];

/// Removes a diarization label at the start of a line, e.g. `Speaker 0:`,
/// `SPEAKER_01:`, `[Speaker A]` or `Locutor 1:`. Only bracketed labels or
/// labels followed by `:` are removed, so ordinary speech is preserved.
fn strip_speaker_label(line: &str) -> &str {
    let (body, close) = match line.chars().next() {
        Some('[') => (&line[1..], Some(']')),
        Some('(') => (&line[1..], Some(')')),
        _ => (line, None),
    };
    let lower = body.to_lowercase();
    let Some(word) = SPEAKER_WORDS.iter().find(|w| lower.starts_with(*w)) else {
        return line;
    };
    let mut rest = body[word.len()..].trim_start_matches([' ', '_', '-']);
    let id_len = rest
        .char_indices()
        .take_while(|(_, c)| c.is_alphanumeric())
        .map(|(i, c)| i + c.len_utf8())
        .last()
        .unwrap_or(0);
    if id_len == 0 || rest[..id_len].chars().count() > 3 {
        return line;
    }
    rest = &rest[id_len..];
    if let Some(close) = close {
        let Some(stripped) = rest.strip_prefix(close) else {
            return line;
        };
        rest = stripped;
        rest = rest.strip_prefix(':').unwrap_or(rest);
    } else {
        let Some(stripped) = rest.strip_prefix(':') else {
            return line;
        };
        rest = stripped;
    }
    rest
}

#[cfg(test)]
mod artifact_tests {
    use super::remove_known_transcription_artifacts;

    #[test]
    fn removes_sonia_ruberti_caption_artifact() {
        assert_eq!(
            remove_known_transcription_artifacts("Legenda por Sônia Ruberti"),
            ""
        );
        assert_eq!(
            remove_known_transcription_artifacts(
                "Texto antes. Legenda por Sônia Ruberti Texto depois."
            ),
            "Texto antes. Texto depois."
        );
    }

    #[test]
    fn removes_speaker_tokens_and_labels() {
        assert_eq!(
            remove_known_transcription_artifacts("<|speaker:0|> Saiu esse modelo novo."),
            "Saiu esse modelo novo."
        );
        assert_eq!(
            remove_known_transcription_artifacts(
                "<|speaker:0|> Primeira frase. <|speaker:1|> Segunda frase."
            ),
            "Primeira frase. Segunda frase."
        );
        assert_eq!(
            remove_known_transcription_artifacts("Speaker 0: Olá\nSPEAKER_01: Tudo bem?"),
            "Olá\nTudo bem?"
        );
        assert_eq!(
            remove_known_transcription_artifacts("[Speaker A] Bom dia."),
            "Bom dia."
        );
        assert_eq!(
            remove_known_transcription_artifacts("Locutor 1: Teste.<|endoftext|>"),
            "Teste."
        );
    }

    #[test]
    fn keeps_speaker_word_in_normal_speech() {
        let text = "O speaker da caixa de som queimou.";
        assert_eq!(remove_known_transcription_artifacts(text), text);
        let text = "Use a < | b para comparar.";
        assert_eq!(remove_known_transcription_artifacts(text), text);
    }

    #[test]
    fn preserves_unrelated_transcription() {
        let text = "Esta é uma transcrição normal.";
        assert_eq!(remove_known_transcription_artifacts(text), text);
    }
}
