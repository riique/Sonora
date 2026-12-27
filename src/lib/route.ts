import type { TranscriptionRoute } from "./tauri";

const MODEL_LABELS: Record<TranscriptionRoute["model"], string> = {
  "assemblyai-stt-3-7": "AssemblyAI-STT-3.7",
  "elevenlabs-scribe-v3": "ElevenLabs Scribe v3",
};

const PROVIDER_LABELS: Record<TranscriptionRoute["provider"], string> = {
  assemblyai: "AssemblyAI",
  "open-router": "OpenRouter",
  elevenlabs: "ElevenLabs",
};

/** One readable line describing the active route: model and provider. */
export function routeSummary(route: TranscriptionRoute | null): string {
  if (!route) return "";
  const provider = PROVIDER_LABELS[route.provider] ?? route.provider;
  const modelLabel = route.provider === "open-router" && route.use_custom_model && route.custom_model?.trim()
    ? route.custom_model.trim()
    : (MODEL_LABELS[route.model] ?? route.model);
  return `${modelLabel} via ${provider}`;
}
