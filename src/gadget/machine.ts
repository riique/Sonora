import type { GadgetVisualState, WidgetVisibilityMode } from "../lib/tauri";

export type GadgetState = GadgetVisualState;
export type GadgetContent =
  | "none"
  | "idle-mark"
  | "idle-actions"
  | "activity"
  | "waveform"
  | "processing-label"
  | "success-mark"
  | "no-speech-message"
  | "error-message";
export type GadgetInteraction = "none" | "passive" | "start" | "recording-controls" | "retry";

export interface GadgetStateDefinition {
  visibility: "hidden" | "visible";
  geometry: { width: number; height: number };
  content: GadgetContent;
  interaction: GadgetInteraction;
  animation: "none" | "reveal" | "morph" | "settle" | "feedback";
  timeoutMs: number | null;
  accessibleLabel: string;
}

/**
 * Single presentation table for every dictation-bar state. React content,
 * timeout scheduling, accessibility and native geometry all key off the same
 * explicit state name; no independent `visible`/`recording`/`loading` soup.
 */
export const GADGET_STATES: Record<GadgetState, GadgetStateDefinition> = {
  hidden: {
    visibility: "hidden",
    geometry: { width: 1, height: 1 },
    content: "none",
    interaction: "none",
    animation: "none",
    timeoutMs: null,
    accessibleLabel: "Barra de ditado oculta",
  },
  idle: {
    visibility: "visible",
    geometry: { width: 68, height: 52 },
    content: "idle-mark",
    interaction: "start",
    animation: "settle",
    timeoutMs: null,
    accessibleLabel: "Sonora pronto para ditar",
  },
  hover: {
    visibility: "visible",
    geometry: { width: 160, height: 52 },
    content: "idle-actions",
    interaction: "start",
    animation: "morph",
    timeoutMs: null,
    accessibleLabel: "Iniciar ditado",
  },
  appearing: {
    visibility: "visible",
    geometry: { width: 68, height: 52 },
    content: "activity",
    interaction: "passive",
    animation: "reveal",
    timeoutMs: 160,
    accessibleLabel: "Iniciando ditado",
  },
  initializing: {
    visibility: "visible",
    geometry: { width: 68, height: 52 },
    content: "activity",
    interaction: "passive",
    animation: "morph",
    timeoutMs: null,
    accessibleLabel: "Preparando microfone",
  },
  recording: {
    visibility: "visible",
    geometry: { width: 204, height: 52 },
    content: "waveform",
    interaction: "recording-controls",
    animation: "reveal",
    timeoutMs: null,
    accessibleLabel: "Gravando ditado",
  },
  stopping: {
    visibility: "visible",
    geometry: { width: 68, height: 52 },
    content: "activity",
    interaction: "passive",
    animation: "settle",
    timeoutMs: null,
    accessibleLabel: "Finalizando gravação",
  },
  processing: {
    visibility: "visible",
    geometry: { width: 180, height: 52 },
    content: "processing-label",
    interaction: "passive",
    animation: "morph",
    timeoutMs: null,
    accessibleLabel: "Processando transcrição",
  },
  processing_long: {
    visibility: "visible",
    geometry: { width: 336, height: 52 },
    content: "processing-label",
    interaction: "passive",
    animation: "morph",
    timeoutMs: null,
    accessibleLabel: "Transcrevendo com a reserva",
  },
  success: {
    visibility: "visible",
    geometry: { width: 52, height: 52 },
    content: "success-mark",
    interaction: "passive",
    animation: "feedback",
    timeoutMs: 520,
    accessibleLabel: "Texto disponível",
  },
  no_speech: {
    visibility: "visible",
    geometry: { width: 192, height: 52 },
    content: "no-speech-message",
    interaction: "passive",
    animation: "feedback",
    timeoutMs: 3200,
    accessibleLabel: "Nenhuma voz encontrada",
  },
  error: {
    visibility: "visible",
    geometry: { width: 356, height: 52 },
    content: "error-message",
    interaction: "retry",
    animation: "feedback",
    timeoutMs: 8000,
    accessibleLabel: "Falha na transcrição",
  },
};

export function restState(mode: WidgetVisibilityMode): GadgetState {
  return mode === "always" ? "idle" : "hidden";
}

export function stateAfterTimeout(
  state: GadgetState,
  mode: WidgetVisibilityMode,
): GadgetState | null {
  if (state === "appearing") return "initializing";
  if (state === "success" || state === "error" || state === "no_speech") return restState(mode);
  return null;
}
