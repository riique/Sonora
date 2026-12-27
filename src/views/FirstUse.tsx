import { useEffect, useState } from "react";
import { Button } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import { KbdCombo, shortcutKeys } from "../components/ui/Kbd";
import { ErrorState, Segmented } from "../components/ui/Surface";
import { routeSummary } from "../lib/route";
import { getApiKeys, getTranscriptionRoute, saveApiKeys, setTranscriptionRoute, type TranscriptionProvider, type TranscriptionRoute } from "../lib/tauri";
import { useShortcuts } from "../lib/useShortcuts";

const PROVIDERS = [
  { value: "open-router", label: "OpenRouter", key: "openrouter" },
  { value: "elevenlabs", label: "ElevenLabs", key: "elevenlabs" },
  { value: "assemblyai", label: "AssemblyAI", key: "assemblyai" },
] as const;

/** Reading pane before the first dictation: the missing key, then the shortcut. */
export function FirstUse() {
  const shortcuts = useShortcuts();
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [route, setRoute] = useState<TranscriptionRoute | null>(null);
  const [provider, setProvider] = useState<TranscriptionProvider>("open-router");
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    Promise.all([getApiKeys(), getTranscriptionRoute()])
      .then(([keys, current]) => {
        // An OpenRouter key alone still works: it is the Whisper fallback.
        setHasKey(PROVIDERS.some((item) => (item.value === current.provider || item.value === "open-router") && keys[item.key]?.some((value) => value.trim())));
        setRoute(current);
        setProvider(current.provider);
      })
      .catch(() => setHasKey(true)); // Never ask for a key we could not check.
  }, []);

  const save = async () => {
    if (!key.trim() || saving || !route) return;
    setSaving(true);
    setError("");
    try {
      const id = PROVIDERS.find((item) => item.value === provider)!.key;
      await saveApiKeys({ ...(await getApiKeys()), [id]: [key.trim()] });
      // The dictation must use the provider whose key was just pasted.
      if (route.provider !== provider) {
        setRoute(await setTranscriptionRoute({
          ...route,
          provider,
          model: provider === "assemblyai" ? "assemblyai-stt-3-7" : "elevenlabs-scribe-v3",
          use_custom_model: false,
        }));
      }
      setKey("");
      setHasKey(true);
    } catch (failure) {
      setError(String(failure));
    } finally {
      setSaving(false);
    }
  };

  if (hasKey === null) return null;
  const heading = "text-[20px] font-semibold leading-7";
  return (
    <>
      <header className="reading-head"><h1 className="font-semibold">{hasKey ? "Tudo pronto" : "Falta uma chave para começar"}</h1></header>
      <div className="steps">
        {!hasKey && (
          <section>
            <h2 className={heading}>1. Cole sua chave de API</h2>
            <p className="text-muted">O Sonora usa o seu provedor de transcrição. A chave fica neste computador.</p>
            <div className="mt-4"><Segmented label="Provedor" value={provider} onChange={setProvider} options={PROVIDERS.map(({ value, label }) => ({ value, label }))} /></div>
            <form className="mt-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
              <Input type="password" spellCheck={false} aria-label="Chave de API" placeholder={`Chave do ${PROVIDERS.find((item) => item.value === provider)!.label}`} value={key} onChange={(event) => setKey(event.target.value)} />
              <Button type="submit" variant="primary" disabled={!key.trim() || saving}>{saving ? "Salvando…" : "Salvar"}</Button>
            </form>
            {error && <div className="mt-3"><ErrorState>{error}</ErrorState></div>}
          </section>
        )}
        <section>
          <h2 className={heading}>{hasKey ? "" : "2. "}Dite em qualquer aplicativo</h2>
          <p className="text-muted">{shortcuts.hold_to_talk ? "Segure enquanto fala e solte." : "Aperte, fale e aperte de novo."} O texto aparece onde está o cursor.</p>
          <div className="mt-4"><KbdCombo keys={shortcutKeys(shortcuts.toggle)} /></div>
          {hasKey && route && <p className="mt-4 text-muted">{routeSummary(route)}</p>}
        </section>
      </div>
    </>
  );
}
