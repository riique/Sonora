//! Direct ElevenLabs Speech-to-Text client (`POST /v1/speech-to-text`).
//!
//! Dictation-oriented defaults: no audio-event tags, no timestamps, filler
//! words removed and numbers as digits. Microphone captures are sent as raw
//! 16 kHz mono PCM (`file_format=pcm_s16le_16`), which ElevenLabs documents as
//! the lower-latency input path. The custom vocabulary becomes `keyterms`.

use reqwest::multipart;
use serde::Deserialize;
use std::{
    collections::HashSet,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, OnceLock,
    },
    time::{Duration, Instant},
};

pub const DEFAULT_BASE_URL: &str = "https://api.elevenlabs.io";
pub const MODEL_SCRIBE_V3: &str = "scribe_v3";
/// Above 100 keyterms ElevenLabs bills a 20-second minimum per request.
pub const MAX_KEYTERMS: usize = 100;
const MAX_KEYTERM_CHARS: usize = 50;
const MAX_KEYTERM_WORDS: usize = 5;
const FORBIDDEN_KEYTERM_CHARS: [char; 7] = ['<', '>', '{', '}', '[', ']', '\\'];

static HTTP_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
/// Set once ElevenLabs rejects `keyterms`, so later dictations skip the retry.
static KEYTERMS_REJECTED: AtomicBool = AtomicBool::new(false);

fn http_client() -> Result<&'static reqwest::Client, String> {
    if let Some(client) = HTTP_CLIENT.get() {
        return Ok(client);
    }
    let client = reqwest::Client::builder()
        .pool_idle_timeout(Duration::from_secs(90))
        .tcp_keepalive(Duration::from_secs(60))
        .build()
        .map_err(|error| error.to_string())?;
    let _ = HTTP_CLIENT.set(client);
    HTTP_CLIENT
        .get()
        .ok_or_else(|| "ElevenLabs HTTP client unavailable".into())
}

/// Opens (or refreshes) the pooled TLS connection so the dictation request
/// does not pay the handshake. The response status is irrelevant.
pub async fn warm_connection() {
    let Ok(client) = http_client() else { return };
    let request = client.head(DEFAULT_BASE_URL).send();
    if let Ok(Ok(response)) = tokio::time::timeout(Duration::from_secs(5), request).await {
        let _ = response.bytes().await;
    }
}

/// Vocabulary terms in the shape ElevenLabs accepts: at most 50 characters,
/// 5 words, and none of `< > { } [ ] \`.
pub fn build_keyterms(vocab: &[crate::vocabulary::VocabularyTerm]) -> Vec<String> {
    let mut ordered: Vec<&crate::vocabulary::VocabularyTerm> =
        vocab.iter().filter(|term| term.enabled).collect();
    ordered.sort_by_key(|term| !term.strict);
    let mut seen = HashSet::new();
    ordered
        .into_iter()
        .map(|term| term.canonical.trim())
        .filter(|term| {
            !term.is_empty()
                && term.chars().count() <= MAX_KEYTERM_CHARS
                && term.split_whitespace().count() <= MAX_KEYTERM_WORDS
                && !term
                    .chars()
                    .any(|c| c.is_control() || FORBIDDEN_KEYTERM_CHARS.contains(&c))
        })
        .filter(|term| seen.insert(term.to_lowercase()))
        .take(MAX_KEYTERMS)
        .map(str::to_string)
        .collect()
}

/// Returns the PCM payload of a 16 kHz, mono, 16-bit WAV, or `None` for any
/// other audio (which is then uploaded unchanged).
pub fn pcm_s16le_16k_mono(wav: &[u8]) -> Option<&[u8]> {
    if wav.len() < 12 || &wav[0..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return None;
    }
    let mut offset = 12;
    let mut format_ok = false;
    while offset + 8 <= wav.len() {
        let id = &wav[offset..offset + 4];
        let size = u32::from_le_bytes(wav[offset + 4..offset + 8].try_into().ok()?) as usize;
        let body_start = offset + 8;
        let body_end = body_start.checked_add(size)?;
        if id == b"fmt " {
            let fmt = wav.get(body_start..body_end)?;
            if fmt.len() < 16 {
                return None;
            }
            let audio_format = u16::from_le_bytes([fmt[0], fmt[1]]);
            let channels = u16::from_le_bytes([fmt[2], fmt[3]]);
            let sample_rate = u32::from_le_bytes([fmt[4], fmt[5], fmt[6], fmt[7]]);
            let bits = u16::from_le_bytes([fmt[14], fmt[15]]);
            format_ok = audio_format == 1 && channels == 1 && sample_rate == 16_000 && bits == 16;
        } else if id == b"data" {
            if !format_ok {
                return None;
            }
            let data = &wav[body_start..body_end.min(wav.len())];
            return (!data.is_empty() && data.len().is_multiple_of(2)).then_some(data);
        }
        // Chunks are word-aligned.
        offset = body_end + (size & 1);
    }
    None
}

#[derive(Debug, Clone)]
pub struct ElevenLabsTranscribeRequest<'a> {
    pub audio: &'a [u8],
    pub ext: &'a str,
    pub api_key: &'a str,
    pub model: &'a str,
    pub keyterms: Vec<String>,
    pub timeout: Duration,
}

#[derive(Debug, Clone)]
pub struct ElevenLabsTranscribeResult {
    pub text: String,
    pub model: String,
    pub language_code: Option<String>,
    pub audio_duration_secs: Option<f64>,
    pub transcription_id: Option<String>,
    pub request_ms: u64,
    pub bytes_sent: u64,
    pub sent_pcm: bool,
    pub keyterms_sent: usize,
}

#[derive(Debug, Deserialize)]
struct SpeechToTextResponse {
    #[serde(default)]
    text: String,
    #[serde(default)]
    language_code: Option<String>,
    #[serde(default)]
    audio_duration_secs: Option<f64>,
    #[serde(default)]
    transcription_id: Option<String>,
}

pub async fn transcribe_audio(
    request: ElevenLabsTranscribeRequest<'_>,
) -> Result<ElevenLabsTranscribeResult, String> {
    transcribe_audio_with_base_url(request, DEFAULT_BASE_URL).await
}

async fn transcribe_audio_with_base_url(
    request: ElevenLabsTranscribeRequest<'_>,
    base_url: &str,
) -> Result<ElevenLabsTranscribeResult, String> {
    if request.audio.is_empty() {
        return Err("ElevenLabs: o áudio está vazio.".into());
    }
    if request.api_key.trim().is_empty() {
        return Err("Configure uma chave da ElevenLabs em Ajustes → Transcrição.".into());
    }
    let keyterms = if KEYTERMS_REJECTED.load(Ordering::Relaxed) {
        Vec::new()
    } else {
        request.keyterms.clone()
    };
    let started = Instant::now();
    match send(&request, base_url, &keyterms).await {
        Err(SendError::Rejected { status, body }) if !keyterms.is_empty() => {
            // A vocabulary problem must never cost the dictation: retry once
            // without keyterms and remember when ElevenLabs named them.
            if body.to_ascii_lowercase().contains("keyterm") {
                KEYTERMS_REJECTED.store(true, Ordering::Relaxed);
            }
            log::warn!(
                "elevenlabs: request with {} keyterms rejected ({status}); retrying without them",
                keyterms.len()
            );
            send(&request, base_url, &[])
                .await
                .map(|out| finish(out, &request, started, 0))
                .map_err(SendError::into_message)
        }
        result => result
            .map(|out| finish(out, &request, started, keyterms.len()))
            .map_err(SendError::into_message),
    }
}

struct SendOutput {
    parsed: SpeechToTextResponse,
    bytes_sent: u64,
    sent_pcm: bool,
}

enum SendError {
    /// 400/422: the request shape was refused (possibly the keyterms).
    Rejected {
        status: u16,
        body: String,
    },
    Other(String),
}

impl SendError {
    fn into_message(self) -> String {
        match self {
            Self::Rejected { status, body } => format_http_error(status, &body),
            Self::Other(message) => message,
        }
    }
}

fn finish(
    out: SendOutput,
    request: &ElevenLabsTranscribeRequest<'_>,
    started: Instant,
    keyterms_sent: usize,
) -> ElevenLabsTranscribeResult {
    ElevenLabsTranscribeResult {
        text: out.parsed.text.trim().to_string(),
        model: request.model.to_string(),
        language_code: out.parsed.language_code,
        audio_duration_secs: out.parsed.audio_duration_secs,
        transcription_id: out.parsed.transcription_id,
        request_ms: started.elapsed().as_millis() as u64,
        bytes_sent: out.bytes_sent,
        sent_pcm: out.sent_pcm,
        keyterms_sent,
    }
}

fn build_form(
    request: &ElevenLabsTranscribeRequest<'_>,
    keyterms: &[String],
) -> Result<(multipart::Form, u64, bool), String> {
    let (payload, file_name, mime, pcm) = match pcm_s16le_16k_mono(request.audio) {
        Some(pcm) => (
            pcm,
            "audio.pcm".to_string(),
            "application/octet-stream",
            true,
        ),
        None => (
            request.audio,
            format!("audio.{}", request.ext.trim_start_matches('.')),
            "application/octet-stream",
            false,
        ),
    };
    let part = multipart::Part::bytes(payload.to_vec())
        .file_name(file_name)
        .mime_str(mime)
        .map_err(|error| format!("ElevenLabs: MIME inválido: {error}"))?;
    let form = dictation_form(request.model, part, pcm, keyterms);
    Ok((form, payload.len() as u64, pcm))
}

/// The dictation request shared by the one-shot and the live upload.
fn dictation_form(
    model: &str,
    file: multipart::Part,
    pcm: bool,
    keyterms: &[String],
) -> multipart::Form {
    let mut form = multipart::Form::new()
        .text("model_id", model.to_string())
        .part("file", file)
        .text("tag_audio_events", "false")
        .text("timestamps_granularity", "none")
        .text("diarize", "false")
        .text("use_multi_channel", "false")
        .text("no_verbatim", "true");
    if pcm {
        form = form.text("file_format", "pcm_s16le_16");
    }
    if model == MODEL_SCRIBE_V3 {
        form = form
            .text("language_code", "pt")
            .text("secondary_language_codes", "en")
            .text("numbers_format", "digits");
    }
    for term in keyterms {
        form = form.text("keyterms", term.clone());
    }
    form
}

/// Set when ElevenLabs refuses a streamed (chunked) upload, so the rest of the
/// session uploads each recording after it ends instead.
static LIVE_UPLOAD_REFUSED: AtomicBool = AtomicBool::new(false);

pub struct LiveUploadRequest {
    pub api_key: String,
    pub model: String,
    pub keyterms: Vec<String>,
    /// Sample rate of the mono blocks the capture tee delivers.
    pub capture_rate: u32,
}

/// A dictation uploaded while it is still being spoken.
///
/// The request opens when recording starts and its body is fed with 16 kHz
/// PCM as the microphone captures it, so stopping only has to send the last
/// few milliseconds before ElevenLabs transcribes. The body completes only
/// after [`LiveUpload::commit`]; a recording that is cancelled or silent drops
/// the connection mid-body, and ElevenLabs never sees a complete request.
pub struct LiveUpload {
    commit: Option<tokio::sync::oneshot::Sender<()>>,
    /// Never sent: dropping it tells the body, which hyper polls on its own
    /// connection task, to fail instead of completing.
    _alive: tokio::sync::oneshot::Sender<()>,
    task: Option<tauri::async_runtime::JoinHandle<Result<ElevenLabsTranscribeResult, String>>>,
    committed_at: Option<Instant>,
}

impl LiveUpload {
    /// Opens the request and returns the tee that feeds it captured blocks,
    /// or `None` when live upload is unavailable this session.
    pub fn start(request: LiveUploadRequest) -> Option<(Self, crate::capture_spool::Tee)> {
        Self::start_with_base_url(request, DEFAULT_BASE_URL.to_string())
    }

    fn start_with_base_url(
        request: LiveUploadRequest,
        base_url: String,
    ) -> Option<(Self, crate::capture_spool::Tee)> {
        if LIVE_UPLOAD_REFUSED.load(Ordering::Relaxed) || request.api_key.trim().is_empty() {
            return None;
        }
        let (block_tx, block_rx) = tokio::sync::mpsc::unbounded_channel::<Vec<i16>>();
        let (commit_tx, commit_rx) = tokio::sync::oneshot::channel();
        let (alive_tx, alive_rx) = tokio::sync::oneshot::channel();
        let task = tauri::async_runtime::spawn(run_live_upload(
            request,
            base_url,
            LiveSignals {
                blocks: block_rx,
                commit: commit_rx,
                alive: alive_rx,
            },
        ));
        let tee: crate::capture_spool::Tee = Box::new(move |block: &[i16]| {
            let _ = block_tx.send(block.to_vec());
        });
        Some((
            Self {
                commit: Some(commit_tx),
                _alive: alive_tx,
                task: Some(task),
                committed_at: None,
            },
            tee,
        ))
    }

    /// Lets the body finish once the capture tee has closed. Call it as soon as
    /// the recording is known to be worth transcribing.
    pub fn commit(&mut self) {
        if let Some(commit) = self.commit.take() {
            let _ = commit.send(());
            self.committed_at = Some(Instant::now());
        }
    }

    /// Commits (if not yet) and waits up to `timeout` for the transcript.
    /// `request_ms` counts from the commit, the moment the user stopped.
    pub async fn finish(mut self, timeout: Duration) -> Result<ElevenLabsTranscribeResult, String> {
        self.commit();
        let committed_at = self.committed_at.unwrap_or_else(Instant::now);
        let Some(mut task) = self.task.take() else {
            return Err("ElevenLabs: envio ao vivo indisponível".into());
        };
        let result = match tokio::time::timeout(timeout, &mut task).await {
            Ok(Ok(result)) => result,
            Ok(Err(error)) => Err(format!("ElevenLabs: envio ao vivo interrompido: {error}")),
            Err(_) => {
                task.abort();
                Err(format!(
                    "ElevenLabs: timeout após {} segundos.",
                    timeout.as_secs()
                ))
            }
        };
        result.map(|mut out| {
            out.request_ms = committed_at.elapsed().as_millis() as u64;
            log::info!(
                "elevenlabs: live upload answered {} ms after stop ({} bytes streamed)",
                out.request_ms,
                out.bytes_sent
            );
            out
        })
    }
}

impl Drop for LiveUpload {
    fn drop(&mut self) {
        // Aborting drops the connection before the body ends, so a discarded
        // recording is never transcribed.
        if let Some(task) = self.task.take() {
            task.abort();
        }
    }
}

/// Body of a live upload: resampled PCM as blocks arrive, then the tail once
/// the tee has closed and the recording was committed.
struct LiveSignals {
    blocks: tokio::sync::mpsc::UnboundedReceiver<Vec<i16>>,
    commit: tokio::sync::oneshot::Receiver<()>,
    alive: tokio::sync::oneshot::Receiver<()>,
}

struct LiveBody {
    blocks: tokio::sync::mpsc::UnboundedReceiver<Vec<i16>>,
    commit: Option<tokio::sync::oneshot::Receiver<()>>,
    alive: tokio::sync::oneshot::Receiver<()>,
    resampler: crate::audio::Resampler,
    bytes_sent: Arc<AtomicU64>,
    done: bool,
}

impl LiveBody {
    async fn next_chunk(&mut self) -> Option<Result<Vec<u8>, std::io::Error>> {
        while !self.done {
            let block = tokio::select! {
                biased;
                _ = &mut self.alive => None,
                block = self.blocks.recv() => Some(block),
            };
            let samples = match block {
                None => return self.discard(),
                Some(Some(block)) => self.resampler.push(&block),
                Some(None) => {
                    self.done = true;
                    let committed = match self.commit.take() {
                        Some(commit) => tokio::select! {
                            biased;
                            _ = &mut self.alive => false,
                            result = commit => result.is_ok(),
                        },
                        None => false,
                    };
                    if !committed {
                        return self.discard();
                    }
                    self.resampler.finish()
                }
            };
            if samples.is_empty() {
                continue;
            }
            let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
            self.bytes_sent
                .fetch_add(bytes.len() as u64, Ordering::Relaxed);
            return Some(Ok(bytes));
        }
        None
    }

    /// Fails the body so the request is aborted without its final chunk.
    fn discard(&mut self) -> Option<Result<Vec<u8>, std::io::Error>> {
        self.done = true;
        Some(Err(std::io::Error::other("gravação descartada")))
    }
}

async fn run_live_upload(
    request: LiveUploadRequest,
    base_url: String,
    signals: LiveSignals,
) -> Result<ElevenLabsTranscribeResult, String> {
    let keyterms = if KEYTERMS_REJECTED.load(Ordering::Relaxed) {
        Vec::new()
    } else {
        request.keyterms
    };
    let bytes_sent = Arc::new(AtomicU64::new(0));
    let body = LiveBody {
        blocks: signals.blocks,
        commit: Some(signals.commit),
        alive: signals.alive,
        resampler: crate::audio::Resampler::new(
            request.capture_rate,
            crate::audio::TARGET_SAMPLE_RATE,
        ),
        bytes_sent: bytes_sent.clone(),
        done: false,
    };
    let stream = futures_util::stream::unfold(body, |mut body| async move {
        body.next_chunk().await.map(|chunk| (chunk, body))
    });
    let part = multipart::Part::stream(reqwest::Body::wrap_stream(stream))
        .file_name("audio.pcm")
        .mime_str("application/octet-stream")
        .map_err(|error| format!("ElevenLabs: MIME inválido: {error}"))?;
    let form = dictation_form(&request.model, part, true, &keyterms);
    let url = format!("{}/v1/speech-to-text", base_url.trim_end_matches('/'));
    let response = http_client()?
        .post(&url)
        .header("xi-api-key", request.api_key.trim())
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("ElevenLabs: falha de rede no envio ao vivo: {e}"))?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|e| format!("ElevenLabs: falha ao ler a resposta: {e}"))?;
    if !status.is_success() {
        let code = status.as_u16();
        if matches!(code, 400 | 411 | 413 | 422) {
            if body.to_ascii_lowercase().contains("keyterm") {
                KEYTERMS_REJECTED.store(true, Ordering::Relaxed);
            } else {
                LIVE_UPLOAD_REFUSED.store(true, Ordering::Relaxed);
                log::warn!("elevenlabs: live upload refused ({code}); uploading after recording from now on");
            }
        }
        return Err(format_http_error(code, &body));
    }
    let parsed: SpeechToTextResponse =
        serde_json::from_str(&body).map_err(|e| format!("ElevenLabs: resposta inválida: {e}"))?;
    Ok(ElevenLabsTranscribeResult {
        text: parsed.text.trim().to_string(),
        model: request.model,
        language_code: parsed.language_code,
        audio_duration_secs: parsed.audio_duration_secs,
        transcription_id: parsed.transcription_id,
        request_ms: 0,
        bytes_sent: bytes_sent.load(Ordering::Relaxed),
        sent_pcm: true,
        keyterms_sent: keyterms.len(),
    })
}

async fn send(
    request: &ElevenLabsTranscribeRequest<'_>,
    base_url: &str,
    keyterms: &[String],
) -> Result<SendOutput, SendError> {
    let (form, bytes_sent, sent_pcm) = build_form(request, keyterms).map_err(SendError::Other)?;
    let url = format!("{}/v1/speech-to-text", base_url.trim_end_matches('/'));
    let exchange = async {
        let response = http_client()
            .map_err(SendError::Other)?
            .post(&url)
            .header("xi-api-key", request.api_key.trim())
            .multipart(form)
            .send()
            .await
            .map_err(|e| SendError::Other(format!("ElevenLabs: falha de rede: {e}")))?;
        let status = response.status();
        let body = response
            .text()
            .await
            .map_err(|e| SendError::Other(format!("ElevenLabs: falha ao ler a resposta: {e}")))?;
        Ok::<_, SendError>((status, body))
    };
    let (status, body) = tokio::time::timeout(request.timeout, exchange)
        .await
        .map_err(|_| {
            SendError::Other(format!(
                "ElevenLabs: timeout após {} segundos.",
                request.timeout.as_secs()
            ))
        })??;
    if !status.is_success() {
        let code = status.as_u16();
        return Err(if matches!(code, 400 | 422) {
            SendError::Rejected { status: code, body }
        } else {
            SendError::Other(format_http_error(code, &body))
        });
    }
    let parsed: SpeechToTextResponse = serde_json::from_str(&body)
        .map_err(|e| SendError::Other(format!("ElevenLabs: resposta inválida: {e}")))?;
    Ok(SendOutput {
        parsed,
        bytes_sent,
        sent_pcm,
    })
}

fn format_http_error(status: u16, body: &str) -> String {
    let detail = truncate_error(body.trim(), 500);
    match status {
        401 => "ElevenLabs: chave de API inválida. Verifique em Ajustes → Transcrição.".into(),
        403 => format!("ElevenLabs: acesso negado (403): {detail}"),
        429 => format!("ElevenLabs: limite de uso ou de requisições atingido (429): {detail}"),
        code => format!("ElevenLabs retornou status {code}: {detail}"),
    }
}

fn truncate_error(value: &str, max_chars: usize) -> String {
    let mut chars = value.chars();
    let shortened: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{shortened}…")
    } else {
        shortened
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vocabulary::{VocabularyCategory, VocabularyTerm};
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    /// Serializes tests that read or flip the process-wide keyterm flag.
    static KEYTERMS_FLAG: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    fn term(canonical: &str, strict: bool, enabled: bool) -> VocabularyTerm {
        VocabularyTerm {
            canonical: canonical.into(),
            aliases: vec!["alias errado".into()],
            category: VocabularyCategory::Other,
            strict,
            enabled,
        }
    }

    #[test]
    fn keyterms_respect_elevenlabs_limits() {
        let vocab = vec![
            term("Tauri", false, true),
            term("Sonora", true, true),
            term("sonora", false, true),
            term("desligado", false, false),
            term("um dois três quatro cinco seis", false, true),
            term("[colchetes]", false, true),
            term(&"x".repeat(51), false, true),
        ];
        assert_eq!(build_keyterms(&vocab), vec!["Sonora", "Tauri"]);

        let many: Vec<_> = (0..150)
            .map(|i| term(&format!("termo{i}"), false, true))
            .collect();
        assert_eq!(build_keyterms(&many).len(), MAX_KEYTERMS);
    }

    #[test]
    fn extracts_pcm_only_from_16k_mono_16bit_wav() {
        let samples = [1i16, -2, 3, -4];
        let wav = crate::audio::create_wav_buffer(&samples);
        let pcm = pcm_s16le_16k_mono(&wav).expect("Sonora WAV is 16 kHz mono PCM");
        assert_eq!(pcm, &[1, 0, 254, 255, 3, 0, 252, 255]);

        let mut stereo = wav.clone();
        stereo[22] = 2;
        assert!(pcm_s16le_16k_mono(&stereo).is_none());
        assert!(pcm_s16le_16k_mono(b"ID3 mp3 bytes").is_none());
    }

    async fn read_request(stream: &mut tokio::net::TcpStream) -> (String, Vec<u8>) {
        let mut buf = Vec::new();
        let mut tmp = [0u8; 4096];
        let header_end = loop {
            let n = stream.read(&mut tmp).await.unwrap();
            assert!(n > 0, "EOF before headers");
            buf.extend_from_slice(&tmp[..n]);
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                break pos + 4;
            }
        };
        let headers = String::from_utf8_lossy(&buf[..header_end]).to_string();
        let length = headers
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().ok())
                    .flatten()
            })
            .expect("multipart body has a known length");
        while buf.len() < header_end + length {
            let n = stream.read(&mut tmp).await.unwrap();
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);
        }
        (headers, buf[header_end..header_end + length].to_vec())
    }

    async fn respond(stream: &mut tokio::net::TcpStream, status: &str, body: &str) {
        let resp = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(resp.as_bytes()).await.unwrap();
    }

    fn field(body: &str, name: &str) -> Vec<String> {
        let marker = format!("name=\"{name}\"\r\n\r\n");
        body.match_indices(&marker)
            .map(|(at, _)| {
                let rest = &body[at + marker.len()..];
                rest[..rest.find("\r\n").unwrap_or(rest.len())].to_string()
            })
            .collect()
    }

    #[tokio::test]
    async fn sends_pcm_with_dictation_defaults_and_retries_without_rejected_keyterms() {
        let _flag = KEYTERMS_FLAG.lock().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let bodies = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
        let bodies_srv = bodies.clone();
        let server = tokio::spawn(async move {
            for attempt in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let (headers, body) = read_request(&mut stream).await;
                bodies_srv
                    .lock()
                    .unwrap()
                    .push((headers, String::from_utf8_lossy(&body).to_string()));
                if attempt == 0 {
                    respond(
                        &mut stream,
                        "422 Unprocessable Entity",
                        r#"{"detail":[{"loc":["body","keyterms"],"msg":"invalid keyterm","type":"value_error"}]}"#,
                    )
                    .await;
                } else {
                    respond(
                        &mut stream,
                        "200 OK",
                        r#"{"language_code":"por","language_probability":0.99,"text":" Olá, Sonora. ","words":[],"audio_duration_secs":1.5,"transcription_id":"tr-1"}"#,
                    )
                    .await;
                }
            }
        });

        let wav = crate::audio::create_wav_buffer(&[10i16, 20, 30, 40]);
        let out = transcribe_audio_with_base_url(
            ElevenLabsTranscribeRequest {
                audio: &wav,
                ext: "wav",
                api_key: " el-key ",
                model: MODEL_SCRIBE_V3,
                keyterms: vec!["Sonora".into(), "Tauri".into()],
                timeout: Duration::from_secs(10),
            },
            &format!("http://{addr}"),
        )
        .await
        .expect("retry without keyterms succeeds");
        server.await.unwrap();

        assert_eq!(out.text, "Olá, Sonora.");
        assert_eq!(out.language_code.as_deref(), Some("por"));
        assert_eq!(out.transcription_id.as_deref(), Some("tr-1"));
        assert!(out.sent_pcm);
        assert_eq!(out.bytes_sent, 8);
        assert_eq!(out.keyterms_sent, 0);

        let bodies = bodies.lock().unwrap();
        let (headers, first) = &bodies[0];
        assert!(headers.starts_with("POST /v1/speech-to-text "));
        assert!(headers.to_ascii_lowercase().contains("xi-api-key: el-key"));
        assert_eq!(field(first, "model_id"), vec!["scribe_v3"]);
        assert_eq!(field(first, "file_format"), vec!["pcm_s16le_16"]);
        assert_eq!(field(first, "language_code"), vec!["pt"]);
        assert_eq!(field(first, "secondary_language_codes"), vec!["en"]);
        assert_eq!(field(first, "tag_audio_events"), vec!["false"]);
        assert_eq!(field(first, "timestamps_granularity"), vec!["none"]);
        assert_eq!(field(first, "diarize"), vec!["false"]);
        assert_eq!(field(first, "use_multi_channel"), vec!["false"]);
        assert_eq!(field(first, "no_verbatim"), vec!["true"]);
        assert_eq!(field(first, "numbers_format"), vec!["digits"]);
        assert_eq!(field(first, "keyterms"), vec!["Sonora", "Tauri"]);
        assert!(
            !first.contains("RIFF"),
            "WAV header must not be uploaded as PCM"
        );
        assert!(field(&bodies[1].1, "keyterms").is_empty());
        assert!(KEYTERMS_REJECTED.load(Ordering::Relaxed));
        KEYTERMS_REJECTED.store(false, Ordering::Relaxed);
    }

    /// Reads a chunked request; `None` when the client hung up before the
    /// terminating zero-length chunk (an incomplete body).
    async fn read_chunked_request(stream: &mut tokio::net::TcpStream) -> (String, Option<Vec<u8>>) {
        let mut buf = Vec::new();
        let mut tmp = [0u8; 8192];
        let header_end = loop {
            let n = stream.read(&mut tmp).await.unwrap();
            assert!(n > 0, "EOF before headers");
            buf.extend_from_slice(&tmp[..n]);
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                break pos + 4;
            }
        };
        let headers = String::from_utf8_lossy(&buf[..header_end]).to_string();
        let mut raw = buf[header_end..].to_vec();
        let mut body = Vec::new();
        loop {
            // Parse every complete chunk available so far.
            while let Some(line_end) = raw.windows(2).position(|w| w == b"\r\n") {
                let size =
                    usize::from_str_radix(std::str::from_utf8(&raw[..line_end]).unwrap(), 16)
                        .unwrap();
                if raw.len() < line_end + 2 + size + 2 {
                    break;
                }
                if size == 0 {
                    return (headers, Some(body));
                }
                body.extend_from_slice(&raw[line_end + 2..line_end + 2 + size]);
                raw.drain(..line_end + 2 + size + 2);
            }
            match stream.read(&mut tmp).await {
                Ok(n) if n > 0 => raw.extend_from_slice(&tmp[..n]),
                _ => return (headers, None),
            }
        }
    }

    fn live_request(capture_rate: u32) -> LiveUploadRequest {
        LiveUploadRequest {
            api_key: "el-key".into(),
            model: MODEL_SCRIBE_V3.into(),
            keyterms: vec!["Sonora".into()],
            capture_rate,
        }
    }

    #[tokio::test]
    async fn live_upload_streams_resampled_pcm_and_finishes_on_commit() {
        let _flag = KEYTERMS_FLAG.lock().await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let (headers, body) = read_chunked_request(&mut stream).await;
            respond(
                &mut stream,
                "200 OK",
                r#"{"language_code":"por","text":" Ao vivo. ","audio_duration_secs":0.5,"transcription_id":"tr-live"}"#,
            )
            .await;
            (headers, body.expect("committed body is complete"))
        });

        let (live, mut tee) =
            LiveUpload::start_with_base_url(live_request(48_000), format!("http://{addr}"))
                .expect("live upload starts");
        let capture: Vec<i16> = (0..24_000)
            .map(|i| ((i % 400) * 50 - 10_000) as i16)
            .collect();
        for block in capture.chunks(480) {
            tee(block);
        }
        drop(tee); // The spool closes its tee when the recording stops.
        let out = live
            .finish(Duration::from_secs(10))
            .await
            .expect("transcript");
        let (headers, body) = server.await.unwrap();

        assert_eq!(out.text, "Ao vivo.");
        assert_eq!(out.transcription_id.as_deref(), Some("tr-live"));
        assert!(out.sent_pcm);
        assert_eq!(out.keyterms_sent, 1);
        assert!(headers
            .to_ascii_lowercase()
            .contains("transfer-encoding: chunked"));
        assert!(headers.to_ascii_lowercase().contains("xi-api-key: el-key"));

        let expected_pcm: Vec<u8> =
            crate::audio::resample(&capture, 48_000, crate::audio::TARGET_SAMPLE_RATE)
                .iter()
                .flat_map(|s| s.to_le_bytes())
                .collect();
        assert_eq!(out.bytes_sent, expected_pcm.len() as u64);
        let marker = b"filename=\"audio.pcm\"\r\nContent-Type: application/octet-stream\r\n\r\n";
        let start = body
            .windows(marker.len())
            .position(|w| w == marker)
            .expect("file part")
            + marker.len();
        assert_eq!(&body[start..start + expected_pcm.len()], &expected_pcm[..]);
        let text = String::from_utf8_lossy(&body).to_string();
        assert_eq!(field(&text, "model_id"), vec!["scribe_v3"]);
        assert_eq!(field(&text, "file_format"), vec!["pcm_s16le_16"]);
        assert_eq!(field(&text, "language_code"), vec!["pt"]);
        assert_eq!(field(&text, "secondary_language_codes"), vec!["en"]);
        assert_eq!(field(&text, "numbers_format"), vec!["digits"]);
        assert_eq!(field(&text, "diarize"), vec!["false"]);
        assert_eq!(field(&text, "use_multi_channel"), vec!["false"]);
        assert_eq!(field(&text, "no_verbatim"), vec!["true"]);
        assert_eq!(field(&text, "keyterms"), vec!["Sonora"]);
    }

    #[tokio::test]
    async fn discarded_live_upload_never_completes_its_body() {
        for commit_before_drop in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = listener.local_addr().unwrap();
            let server = tokio::spawn(async move {
                let (mut stream, _) = listener.accept().await.unwrap();
                read_chunked_request(&mut stream).await.1
            });
            let (mut live, mut tee) =
                LiveUpload::start_with_base_url(live_request(16_000), format!("http://{addr}"))
                    .expect("live upload starts");
            tee(&[1, 2, 3, 4]);
            if commit_before_drop {
                // A committed upload dropped mid-flight (timeout, app exit)
                // must still abort; keep the tee open so the body is unfinished.
                live.commit();
                tokio::time::sleep(Duration::from_millis(50)).await;
                drop(live);
                drop(tee);
            } else {
                // Cancelled or silent: the tee closes, nothing is committed.
                drop(tee);
                tokio::time::sleep(Duration::from_millis(50)).await;
                drop(live);
            }
            let body = tokio::time::timeout(Duration::from_secs(5), server)
                .await
                .expect("server sees the connection end")
                .unwrap();
            assert!(
                body.is_none(),
                "body completed (commit_before_drop={commit_before_drop})"
            );
        }
    }

    #[tokio::test]
    async fn auth_failure_is_reported_without_retry() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let _ = read_request(&mut stream).await;
            respond(
                &mut stream,
                "401 Unauthorized",
                r#"{"detail":{"status":"invalid_api_key"}}"#,
            )
            .await;
        });
        let error = transcribe_audio_with_base_url(
            ElevenLabsTranscribeRequest {
                audio: b"ID3 not wav",
                ext: "mp3",
                api_key: "bad",
                model: MODEL_SCRIBE_V3,
                keyterms: Vec::new(),
                timeout: Duration::from_secs(10),
            },
            &format!("http://{addr}"),
        )
        .await
        .unwrap_err();
        server.await.unwrap();
        assert!(error.contains("chave de API inválida"), "{error}");
    }
}
