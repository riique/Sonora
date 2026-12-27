import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Square, X } from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import {
  acknowledgeGadgetRendered,
  cancelRecording,
  getRecordingStatus,
  getShortcuts,
  getWidgetPreferences,
  retryTranscription,
  setGadgetVisualState,
  toggleRecordingState,
  type HistoryEntry,
  type GadgetPresentation,
  type PipelineProgressEvent,
  type RecordingStatus,
  type WidgetPreferences,
  type WidgetVisibilityMode,
} from "../lib/tauri";
import {
  GADGET_STATES,
  restState,
  stateAfterTimeout,
  type GadgetState,
} from "../gadget/machine";
import {
  belongsToRecordingSession,
  shouldApplyRecordingStatus,
} from "../recording/status";
import { formatClock, useElapsed } from "../recording/useOnAir";

const BAR_COUNT = 18;
const WAVE_WEIGHTS = [
  0.18, 0.28, 0.42, 0.6, 0.78, 0.92, 0.7, 0.48, 0.82,
  1, 0.76, 0.58, 0.88, 0.72, 0.54, 0.38, 0.26, 0.18,
];

function shortcutLabel(value: string): string {
  return value.replace("CommandOrControl", "Ctrl").replace("Control", "Ctrl").split("+").join(" ");
}

export function GadgetApp() {
  const [state, setState] = useState<GadgetState>("hidden");
  const [visibilityMode, setVisibilityMode] = useState<WidgetVisibilityMode>("auto");
  const [audioLevel, setAudioLevel] = useState(0);
  const [shortcut, setShortcut] = useState("Ctrl B");
  const [failure, setFailure] = useState<{ id: string; message: string; canRetry: boolean } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [progressMessage, setProgressMessage] = useState<string | null>(null);
  const elapsed = useElapsed(state === "recording" ? "live" : "off");
  const pillRef = useRef<HTMLDivElement>(null);
  const operationRef = useRef(0);
  const stateRef = useRef<GadgetState>("hidden");
  const modeRef = useRef<WidgetVisibilityMode>("auto");
  const presentationRef = useRef<GadgetPresentation | null>(null);
  const lastRenderAckRef = useRef("");
  const visualStateQueueRef = useRef<Promise<void>>(Promise.resolve());
  const latestRecordingRevisionRef = useRef(-1);
  const activeSessionIdRef = useRef<string | null>(null);

  const reportRendered = useCallback((force = false) => {
    const element = pillRef.current;
    const presentation = presentationRef.current;
    if (
      !element
      || !presentation
      || GADGET_STATES[stateRef.current].visibility === "hidden"
      || presentation.visual_state !== stateRef.current
    ) return;

    const rect = element.getBoundingClientRect();
    const parentRect = element.parentElement?.getBoundingClientRect();
    if (!parentRect) return;
    // getBoundingClientRect includes the reveal/morph transform. Preserve the
    // layout footprint used by native hit-testing while the pill animates.
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const measured = {
      x: rect.left + rect.width / 2 - width / 2 - parentRect.left,
      y: rect.top + rect.height / 2 - height / 2 - parentRect.top,
      width,
      height,
    };
    const acknowledgementKey = `${presentation.generation}:${JSON.stringify(measured)}`;
    if (!force && acknowledgementKey === lastRenderAckRef.current) return;
    lastRenderAckRef.current = acknowledgementKey;
    void acknowledgeGadgetRendered(presentation, measured)
      .then((accepted) => {
        if (!accepted && lastRenderAckRef.current === acknowledgementKey) {
          lastRenderAckRef.current = "";
        }
      })
      .catch((error) => {
        if (lastRenderAckRef.current === acknowledgementKey) lastRenderAckRef.current = "";
        console.error("acknowledge_gadget_rendered failed:", error);
      });
  }, []);

  const transition = useCallback((next: GadgetState) => {
    if (stateRef.current === next) return;
    stateRef.current = next;
    setState(next);
    visualStateQueueRef.current = visualStateQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        // A newer transition already owns presentation. Skipping stale queue
        // entries prevents duplicate native resizes from resetting input state.
        if (stateRef.current !== next) return;
        const presentation = await setGadgetVisualState(next);
        if (stateRef.current !== next) return;
        presentationRef.current = presentation;
        if (presentation.visual_state !== next) {
          stateRef.current = presentation.visual_state;
          setState(presentation.visual_state);
        }
        if (presentation.visual_state === "hidden") {
          lastRenderAckRef.current = "";
          return;
        }
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => reportRendered(true));
        });
      })
      .catch((error) => console.error("set_gadget_visual_state failed:", error));
  }, [reportRendered]);

  const transitionToRest = useCallback(() => {
    setAudioLevel(0);
    transition(restState(modeRef.current));
  }, [transition]);

  const applyRecordingStatus = useCallback((status: RecordingStatus) => {
    if (!shouldApplyRecordingStatus(latestRecordingRevisionRef.current, status)) return;
    latestRecordingRevisionRef.current = status.revision;
    activeSessionIdRef.current = status.session_id ?? null;

    if (status.phase === "starting") {
      setFailure(null);
      setRetrying(false);
      setProgressMessage(null);
      setAudioLevel(0);
      transition("appearing");
    } else if (status.phase === "recording") {
      setFailure(null);
      setAudioLevel(0);
      transition("recording");
    } else if (status.phase === "stopping") {
      setAudioLevel(0);
      transition("stopping");
    } else if (status.phase === "cancelling") {
      transitionToRest();
    } else if (!(["success", "error", "no_speech"] as GadgetState[]).includes(stateRef.current)) {
      transitionToRest();
    }
  }, [transition, transitionToRest]);

  useEffect(() => {
    let mounted = true;
    let subscriptions: Array<() => void> = [];

    const setup = async () => {
      subscriptions = await Promise.all([
        listen<RecordingStatus>("recording-initializing", (event) => applyRecordingStatus(event.payload)),
        listen<RecordingStatus>("recording-started", (event) => applyRecordingStatus(event.payload)),
        listen<RecordingStatus>("recording-stopped", (event) => applyRecordingStatus(event.payload)),
        listen<RecordingStatus>("recording-cancelled", (event) => applyRecordingStatus(event.payload)),
        listen<RecordingStatus>("recording-idle", (event) => applyRecordingStatus(event.payload)),
        listen<RecordingStatus>("recording-no-speech", ({ payload }) => {
          if (!payload.session_id || payload.session_id !== activeSessionIdRef.current
            || payload.revision < latestRecordingRevisionRef.current) return;
          setFailure(null);
          setRetrying(false);
          setProgressMessage(null);
          transition("no_speech");
        }),
        listen<number>("audio-level", (event) => {
        const level = Number.isFinite(event.payload) ? Math.max(0, Math.min(1, event.payload)) : 0;
        setAudioLevel((previous) => Math.abs(previous - level) < 0.005 ? previous : level);
        }),
        listen<{ active: boolean; operation_id: number; cancelled: boolean }>("transcribing", (event) => {
        if (event.payload.operation_id < operationRef.current) return;
        operationRef.current = event.payload.operation_id;
        if (event.payload.cancelled) { transitionToRest(); return; }
        if (event.payload.active) {
          transition("processing");
        } else if (["processing", "processing_long", "stopping"].includes(stateRef.current)) {
          setFailure({ id: "", message: "Não foi possível concluir o ditado.", canRetry: false });
          transition("error");
        }
        }),
        listen<number>("operation-cancelled", (event) => { if (event.payload < operationRef.current) return; operationRef.current = event.payload; setRetrying(false); transitionToRest(); }),
        listen<string>("capture-error", (event) => { setFailure({ id: "", message: event.payload, canRetry: false }); transition("error"); }),
        listen<string>("storage-error", (event) => { setFailure({ id: "", message: event.payload, canRetry: false }); transition("error"); }),
        listen<HistoryEntry>("transcription-saved", (event) => {
        const entry = event.payload;
        if (entry.source && entry.source !== "mic") return;
        if (!belongsToRecordingSession(entry, activeSessionIdRef.current)) return;
        setRetrying(false);
        setProgressMessage(null);
        if (entry.is_error) {
          setFailure({
            id: entry.id,
            message: entry.error_message || "Não foi possível transcrever.",
            canRetry: Boolean(entry.audio_path) && !entry.text,
          });
          transition("error");
        } else {
          setFailure(null);
          transition("success");
        }
        }),
        listen<PipelineProgressEvent>("pipeline-progress", (event) => {
        const progress = event.payload;
        if (progress.operation_id < operationRef.current) return;
        operationRef.current = progress.operation_id;
        if (progress.kind === "complete") {
          setProgressMessage(null);
          return;
        }
        if (progress.message) setProgressMessage(progress.message);
        if (progress.kind === "fallback_started") transition("processing_long");
        }),
        listen<WidgetPreferences>("widget-preferences-changed", (event) => {
        const mode = event.payload.visibility_mode;
        modeRef.current = mode;
        setVisibilityMode(mode);
        if (["hidden", "idle", "hover"].includes(stateRef.current)) transition(restState(mode));
        }),
      ]);

      if (!mounted) {
        subscriptions.forEach((unlisten) => unlisten());
        subscriptions = [];
        return;
      }

      const [status, preferences, shortcuts] = await Promise.all([
        getRecordingStatus(),
        getWidgetPreferences(),
        getShortcuts(),
      ]);
      if (!mounted) return;
      modeRef.current = preferences.visibility_mode;
      setVisibilityMode(preferences.visibility_mode);
      setShortcut(shortcutLabel(shortcuts.toggle));
      applyRecordingStatus(status);
    };
    void setup().catch((error) => console.error("gadget bootstrap failed:", error));

    return () => {
      mounted = false;
      subscriptions.forEach((unlisten) => unlisten());
    };
  }, [applyRecordingStatus, transition]);

  useEffect(() => {
    const timeout = GADGET_STATES[state].timeoutMs;
    if (timeout === null) return;
    const timer = window.setTimeout(() => {
      const next = stateAfterTimeout(stateRef.current, modeRef.current);
      if (next) transition(next);
    }, timeout);
    return () => window.clearTimeout(timer);
  }, [state, transition]);

  useEffect(() => {
    reportRendered();
    const element = pillRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => reportRendered());
    observer.observe(element);
    return () => observer.disconnect();
  }, [state, reportRendered]);

  useEffect(() => {
    const handleNativeRepaint = () => {
      window.requestAnimationFrame(() => reportRendered(true));
    };
    window.addEventListener("sonora-gadget-repaint", handleNativeRepaint);
    return () => window.removeEventListener("sonora-gadget-repaint", handleNativeRepaint);
  }, [reportRendered]);

  const startOrStop = async () => {
    if (["idle", "hover"].includes(stateRef.current)) transition("appearing");
    if (stateRef.current === "recording") transition("stopping");
    try {
      await toggleRecordingState();
    } catch (error) {
      setFailure({ id: "", message: typeof error === "string" ? error : "Não foi possível acessar o microfone.", canRetry: false });
      transition("error");
    }
  };

  const cancel = async () => {
    try {
      await cancelRecording();
    } catch (error) {
      console.error("cancel_recording failed:", error);
    }
  };

  const retry = async () => {
    if (!failure?.canRetry || retrying) return;
    setRetrying(true);
    transition("processing");
    try {
      await retryTranscription(failure.id);
    } catch (error) {
      setRetrying(false);
      setFailure((current) => current ? { ...current, message: typeof error === "string" ? error : "A retranscrição falhou." } : current);
      transition("error");
    }
  };

  if (state === "hidden") return null;

  return (
    <div className="gadget-window">
      <div
        ref={pillRef}
        className={`gadget-stage gadget-stage--${GADGET_STATES[state].animation}`}
        onPointerEnter={() => {
          if (stateRef.current === "idle" && visibilityMode === "always") transition("hover");
        }}
        onPointerLeave={() => {
          if (stateRef.current === "hover") transition("idle");
        }}
        aria-live="polite"
        aria-label={GADGET_STATES[state].accessibleLabel}
      >
        <GadgetPill
          state={state}
          level={audioLevel}
          shortcut={shortcut}
          elapsed={elapsed}
          failure={failure}
          retrying={retrying}
          progressMessage={progressMessage}
          onToggle={() => void startOrStop()}
          onCancel={() => void cancel()}
          onDismiss={() => { void cancel(); transitionToRest(); }}
          onRetry={() => void retry()}
        />
      </div>
    </div>
  );
}

interface GadgetPillProps {
  state: Exclude<GadgetState, "hidden">;
  level: number;
  shortcut: string;
  elapsed: number;
  failure: { id: string; message: string; canRetry: boolean } | null;
  retrying: boolean;
  progressMessage: string | null;
  onToggle: () => void;
  onCancel: () => void;
  onDismiss: () => void;
  onRetry: () => void;
}

function GadgetPill({ state, level, shortcut, elapsed, failure, retrying, progressMessage, onToggle, onCancel, onDismiss, onRetry }: GadgetPillProps) {
  if (state === "idle") {
    return <button type="button" onClick={onToggle} className="sonora-bar sonora-bar--idle" aria-label={`Iniciar ditado. ${shortcut}`}><MiniWave /></button>;
  }
  if (state === "hover") {
    return (
      <button type="button" onClick={onToggle} className="sonora-bar sonora-bar--hover" aria-label={`Iniciar ditado. ${shortcut}`}>
        <MiniWave /><span>Ditar</span><span className="sonora-bar__shortcut">{shortcut}</span>
      </button>
    );
  }
  if (state === "recording") {
    return (
      <div className="sonora-bar sonora-bar--recording" role="status">
        <BarButton label="Cancelar e descartar" onClick={onCancel}><X aria-hidden /></BarButton>
        <Waveform level={level} />
        <span className="sonora-bar__clock" aria-hidden>{formatClock(elapsed)}</span>
        <BarButton label="Parar e transcrever" onClick={onToggle} primary><Square className="fill-current" style={{ width: 9, height: 9 }} strokeWidth={0} aria-hidden /></BarButton>
      </div>
    );
  }
  if (state === "processing" || state === "processing_long") {
    const text = retrying ? "Tentando de novo…" : progressMessage || "Transcrevendo…";
    return (
      <div className={`sonora-bar sonora-bar--${state}`} role="status" title={text}>
        <span className="sonora-bar__text">{text}</span>
        <BarButton label="Cancelar processamento" onClick={onCancel}><X aria-hidden /></BarButton>
      </div>
    );
  }
  if (state === "success") {
    return <div className="sonora-bar sonora-bar--success" role="status" aria-label="Texto disponível"><Check strokeWidth={2.2} aria-hidden /></div>;
  }
  if (state === "no_speech") {
    return <div className="sonora-bar sonora-bar--no_speech" role="status" aria-live="polite">Nenhuma voz encontrada</div>;
  }
  if (state === "error") {
    return (
      <div className="sonora-bar sonora-bar--error" role="alert" title={failure?.message}>
        <span className="sonora-bar__text">{failure?.message || "Não foi possível concluir"}</span>
        {failure?.canRetry && (
          <button type="button" onClick={onRetry} disabled={retrying} className="sonora-bar__retry" aria-label="Tentar transcrever o áudio salvo novamente">Tentar de novo</button>
        )}
        <BarButton label="Dispensar aviso" onClick={onDismiss}><X aria-hidden /></BarButton>
      </div>
    );
  }
  return <div className="sonora-bar sonora-bar--activity" role="status"><MiniWave active={state !== "stopping"} /></div>;
}

function BarButton({ label, onClick, primary = false, children }: { label: string; onClick: () => void; primary?: boolean; children: React.ReactNode }) {
  return <button type="button" onClick={onClick} className={`sonora-bar__control ${primary ? "sonora-bar__control--primary" : ""}`} aria-label={label}>{children}</button>;
}

function MiniWave({ active = false }: { active?: boolean }) {
  return <span className={`mini-wave ${active ? "mini-wave--active" : ""}`} aria-hidden>{[4, 8, 12, 8, 4].map((height, index) => <span key={index} style={{ height }} />)}</span>;
}

function Waveform({ level }: { level: number }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef(0);
  const envelopeRef = useRef(0);

  useEffect(() => {
    targetRef.current = Math.min(1, Math.max(0, level));
  }, [level]);

  useEffect(() => {
    let frame = 0;
    let phase = 0;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const tick = () => {
      const target = targetRef.current;
      const current = envelopeRef.current;
      envelopeRef.current += (target - current) * (target > current ? 0.42 : 0.12);
      const envelope = envelopeRef.current < 0.008 ? 0 : envelopeRef.current;
      if (!reduceMotion && envelope > 0) phase += 0.11 + envelope * 0.035;
      Array.from(containerRef.current?.children ?? []).forEach((child, index) => {
        const weight = WAVE_WEIGHTS[index] ?? 0.3;
        const organic = envelope > 0 && !reduceMotion ? 0.92 + Math.sin(phase + index * 0.73) * 0.09 : 1;
        const height = 3 + envelope * 17 * weight * organic;
        const bar = child as HTMLElement;
        bar.style.height = `${Math.max(3, Math.min(20, height))}px`;
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  return <div ref={containerRef} className="live-wave" aria-hidden>{Array.from({ length: BAR_COUNT }).map((_, index) => <span key={index} />)}</div>;
}

/** Deterministic visual QA surface; reachable only from the Vite dev build. */
export function GadgetPreviewApp() {
  const [level, setLevel] = useState(0.66);
  const states: Array<Exclude<GadgetState, "hidden">> = ["idle", "hover", "initializing", "recording", "processing", "processing_long", "success", "no_speech", "error"];
  const noop = () => undefined;
  return (
    <main className="gadget-preview">
      <header className="flex items-center justify-between">
        <h1 className="text-[20px] font-semibold leading-7">Barra de ditado</h1>
        <label className="flex items-center gap-2">Nível<input type="range" min="0" max="1" step="0.01" value={level} onChange={(event) => setLevel(Number(event.target.value))} /></label>
      </header>
      <div className="gadget-preview__grid">
        {["#f3f3f3", "#262626"].map((background) => (
          <div key={background} style={{ background, color: background === "#262626" ? "#b5b5b5" : "#555" }}>
            {states.map((previewState) => (
              <div key={previewState} className="gadget-preview__row">
                <span>{previewState}</span>
                <span className="flex"><GadgetPill state={previewState} level={level} shortcut="Ctrl B" elapsed={12_000} failure={{ id: "preview", message: "Falha na transcrição", canRetry: true }} retrying={false} progressMessage={previewState === "processing_long" ? "ElevenLabs indisponível · usando OpenRouter" : null} onToggle={noop} onCancel={noop} onDismiss={noop} onRetry={noop} /></span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </main>
  );
}
