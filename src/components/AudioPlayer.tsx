import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Pause, Play } from "lucide-react";
import { formatDuration } from "../lib/format";
import { wavePeaks } from "../lib/peaks";
import { readHistoryAudio } from "../lib/tauri";

const BARS = 72;
/** Longer recordings only load when played, so browsing the list stays light. */
const MAX_PREVIEW_MS = 5 * 60_000;

function audioMimeType(path: string | null | undefined): string {
  const extension = path?.split(".").pop()?.toLowerCase();
  return ({
    wav: "audio/wav",
    wave: "audio/wav",
    mp3: "audio/mpeg",
    m4a: "audio/mp4",
    mp4: "audio/mp4",
    aac: "audio/mp4",
    flac: "audio/flac",
    ogg: "audio/ogg",
    oga: "audio/ogg",
    webm: "audio/webm",
  } as Record<string, string>)[extension ?? ""] ?? "application/octet-stream";
}

/** Player for one saved recording. Mount it with a `key` per recording. */
export function AudioPlayer({ id, path, durationMs, onError }: { id: string; path?: string | null; durationMs?: number; onError: (message: string) => void }) {
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [position, setPosition] = useState(0);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const url = useRef<string | null>(null);
  const bytes = useRef<Promise<Uint8Array<ArrayBuffer>> | null>(null);
  const mounted = useRef(true);

  const read = useCallback(() => {
    bytes.current ??= readHistoryAudio(id).catch((error) => {
      bytes.current = null;
      throw error;
    });
    return bytes.current;
  }, [id]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (audio.current) {
        audio.current.pause();
        audio.current.removeAttribute("src");
        audio.current.load();
        audio.current = null;
      }
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = null;
    };
  }, []);

  useEffect(() => {
    if (!durationMs || durationMs > MAX_PREVIEW_MS || typeof OfflineAudioContext === "undefined") return;
    let active = true;
    // Moving quickly through the list must not read every file on the way.
    const timer = window.setTimeout(() => {
      read()
        .then((data) => new OfflineAudioContext(1, 1, 16_000).decodeAudioData(data.slice().buffer))
        .then((decoded) => { if (active) setPeaks(wavePeaks(decoded.getChannelData(0), BARS)); })
        .catch(() => {}); // The drawing is optional; playing reports real errors.
    }, 150);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [durationMs, read]);

  const load = async (): Promise<HTMLAudioElement | null> => {
    if (audio.current) return audio.current;
    setLoading(true);
    try {
      const data = await read();
      if (!mounted.current) return null;
      if (audio.current) return audio.current;
      url.current = URL.createObjectURL(new Blob([data], { type: audioMimeType(path) }));
      const element = new Audio(url.current);
      const total = () => (Number.isFinite(element.duration) && element.duration > 0 ? element.duration : (durationMs ?? 0) / 1000);
      element.onplay = () => setPlaying(true);
      element.onpause = () => setPlaying(false);
      element.ontimeupdate = () => setPosition(total() ? Math.min(1, element.currentTime / total()) : 0);
      element.onended = () => {
        setPlaying(false);
        setPosition(0);
        element.currentTime = 0;
      };
      element.onerror = () => {
        if (mounted.current && audio.current) onError("Não foi possível reproduzir o áudio salvo.");
      };
      audio.current = element;
      return element;
    } finally {
      if (mounted.current) setLoading(false);
    }
  };

  const toggle = async () => {
    try {
      const element = await load();
      if (!element) return;
      if (element.paused) await element.play();
      else element.pause();
    } catch (error) {
      if (mounted.current) onError(String(error));
    }
  };

  const seek = async (next: number) => {
    setPosition(next);
    try {
      const element = await load();
      if (!element) return;
      const total = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : (durationMs ?? 0) / 1000;
      element.currentTime = next * total;
    } catch (error) {
      if (mounted.current) onError(String(error));
    }
  };

  const total = formatDuration(durationMs);
  const elapsed = Math.round((position * (durationMs ?? 0)) / 1000);
  const started = position > 0 || playing;
  return (
    <div className="flex items-center gap-4">
      <button type="button" className="btn w-8 px-0" disabled={loading} onClick={() => void toggle()} aria-label={playing ? "Pausar áudio" : "Ouvir áudio"}>
        {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : playing ? <Pause className="h-3.5 w-3.5 fill-current" aria-hidden /> : <Play className="h-3.5 w-3.5 fill-current" aria-hidden />}
      </button>
      <div className="wave">
        {Array.from({ length: BARS }, (_, index) => (
          <i key={index} className={started && index / BARS < position ? "played" : undefined} style={{ height: Math.max(2, Math.round((peaks?.[index] ?? 0) * 28)) }} aria-hidden />
        ))}
        <input type="range" min={0} max={1} step={0.01} value={position} onChange={(event) => void seek(Number(event.target.value))} aria-label="Posição do áudio" aria-valuetext={`${elapsed} segundos`} />
      </div>
      {total && <span className="min-w-8 text-right text-muted">{started ? `${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, "0")}` : total}</span>}
    </div>
  );
}
