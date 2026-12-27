import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Button } from "../components/ui/Button";
import { ErrorState } from "../components/ui/Surface";
import { cancelRecording, transcribeFile } from "../lib/tauri";

type Status = "idle" | "transcribing" | "done" | "error";

const AUDIO_EXTENSIONS = ["wav", "mp3", "m4a", "flac", "ogg", "aac", "webm", "mp4"];

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** File transcription panel, opened from Ditados. Uses the active pipeline and never pastes. */
export function TranscricaoView({ onClose }: { onClose?: () => void } = {}) {
  const busy = useRef(false);
  const [filePath, setFilePath] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState<Status>("idle");
  const [result, setResult] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let mounted = true;
    void getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === "over" || payload.type === "enter") {
        setDragging(true);
        return;
      }
      if (payload.type === "leave") {
        setDragging(false);
        return;
      }
      if (payload.type === "drop") {
        setDragging(false);
        const dropped = payload.paths?.[0];
        const extension = dropped?.split(".").pop()?.toLowerCase() ?? "";
        if (dropped && AUDIO_EXTENSIONS.includes(extension)) selectPath(dropped);
      }
    }).then((dispose) => {
      if (!mounted) dispose(); else unlisten = dispose;
    }).catch((failure) => { if (mounted) setError(String(failure)); });
    return () => { mounted = false; unlisten?.(); };
  }, []);

  const selectPath = (path: string) => {
    if (busy.current) return;
    setFilePath(path);
    setStatus("idle");
    setResult("");
    setError("");
  };

  const handleBrowse = async () => {
    try {
      const selected = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "Áudio", extensions: AUDIO_EXTENSIONS }],
      });
      if (typeof selected === "string") selectPath(selected);
    } catch (browseError) {
      setError(String(browseError));
      setStatus("error");
    }
  };

  const handleTranscribe = async () => {
    if (!filePath || busy.current) return;
    busy.current = true;
    setStatus("transcribing");
    setError("");
    setResult("");
    try {
      setResult(await transcribeFile(filePath));
      setStatus("done");
    } catch (transcriptionError) {
      setError(typeof transcriptionError === "string" ? transcriptionError : String(transcriptionError));
      setStatus("error");
    } finally { busy.current = false; }
  };

  const transcribing = status === "transcribing";

  return (
    <>
      <header className="reading-head">
        <h1 className="font-semibold">Transcrever arquivo</h1>
        <div className="flex flex-none gap-2">
          {onClose && !transcribing && <Button onClick={onClose}>Fechar</Button>}
          {transcribing && <Button onClick={() => void cancelRecording().catch((e) => setError(String(e)))}>Cancelar transcrição</Button>}
          {filePath && <Button variant="primary" disabled={transcribing} onClick={handleTranscribe}>{transcribing ? "Transcrevendo…" : "Transcrever arquivo"}</Button>}
        </div>
      </header>
      <div className="reading-body flex flex-col gap-4">
        <button
          type="button"
          disabled={transcribing}
          onClick={handleBrowse}
          className={
            "flex min-h-32 w-full max-w-none flex-1 flex-col items-center justify-center rounded-lg border border-dashed px-6 text-center hover:bg-fill disabled:hover:bg-transparent " +
            (dragging ? "border-ink bg-fill" : "border-muted")
          }
          aria-describedby="upload-formats"
        >
          <span className="max-w-full wrap-break-word text-[20px] font-semibold leading-7">{filePath ? baseName(filePath) : "Arraste um áudio ou clique para escolher"}</span>
          <span id="upload-formats" className="text-muted">
            {filePath ? "Clique para escolher outro" : <>WAV, MP3, M4A, FLAC, OGG, AAC, WEBM ou MP4<br />O resultado entra na lista de ditados e não é colado em lugar nenhum.</>}
          </span>
        </button>
        {error && <ErrorState>{error}</ErrorState>}
        {status === "done" && (
          <div>
            <p className="text-green" role="status">Pronto. O texto já está na lista.</p>
            <p className="reading-text mt-2">{result}</p>
          </div>
        )}
      </div>
    </>
  );
}
