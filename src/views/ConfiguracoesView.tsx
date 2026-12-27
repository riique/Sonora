import { Fragment, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Eye, EyeOff } from "lucide-react";
import {
  getWidgetPreferences,
  setWidgetVisibilityMode,
  listAudioDevices,
  getInputDevice,
  setInputDevice,
  startMicTest,
  stopMicTest,
  onMicTestLevel,
  getVocabulary,
  setVocabulary,
  getVocabularySuggestions,
  resolveVocabularySuggestion,
  getRunAsAdmin,
  setRunAsAdmin,
  type RunAsAdminStatus,
  getTranscriptionRoute,
  setTranscriptionRoute,
  getApiKeys,
  saveApiKeys,
  type CorrectionEvent,
  type MicReadyMode,
  type TranscriptionModel,
  type TranscriptionProvider,
  type TranscriptionRoute,
  type VocabularyTerm,
  type WidgetVisibilityMode,
} from "../lib/tauri";
import { getThemePreference, setThemePreference, type ThemePreference } from "../lib/theme";
import { Button } from "../components/ui/Button";
import { Input, Select } from "../components/ui/Input";
import { Toggle } from "../components/ui/Toggle";
import { ErrorState, Group, Pages, Row, Segmented } from "../components/ui/Surface";
import { UpdateRows } from "./UpdatesSection";
import { useFeatures } from "../lib/useFeatures";
import { ShortcutSettings } from "./AtalhosView";
import type { SettingsTab } from "./index";

const TABS: { key: SettingsTab; label: string }[] = [
  { key: "geral", label: "Geral" },
  { key: "gravacao", label: "Gravação" },
  { key: "transcricao", label: "Transcrição" },
  { key: "vocabulario", label: "Vocabulário" },
];

const MIC_READY_HINTS: Record<MicReadyMode, string> = {
  off: "Só abre ao gravar. Headsets sem fio podem cortar o início.",
  after_use: "Fica aberto por 10 minutos depois de cada ditado.",
  always: "Fica aberto o tempo todo. O Windows mostra em uso.",
};

export function ConfiguracoesView({ tab: controlledTab, onTabChange }: { tab?: SettingsTab; onTabChange?: (tab: SettingsTab) => void } = {}) {
  const [localTab, setLocalTab] = useState<SettingsTab>("geral");
  const tab = controlledTab ?? localTab;
  return (
    <Pages label="Páginas de ajustes" pages={TABS} current={tab} onSelect={onTabChange ?? setLocalTab} fill={tab === "vocabulario"}>
      {tab === "geral" && <GeralTab />}
      {tab === "gravacao" && <><ShortcutSettings /><MicrophoneSettings /></>}
      {tab === "transcricao" && <TranscricaoTab />}
      {tab === "vocabulario" && <VocabularioTab />}
    </Pages>
  );
}

/* --------------------------------- Geral --------------------------------- */

function GeralTab() {
  const [theme, setTheme] = useState<ThemePreference>(getThemePreference());
  const [startup, setStartup] = useState(false);
  const [startupError, setStartupError] = useState("");
  const [runAsAdmin, setRunAsAdminState] = useState<RunAsAdminStatus | null>(null);
  const [runAsAdminError, setRunAsAdminError] = useState("");
  const [widgetVisibility, setWidgetVisibility] = useState<WidgetVisibilityMode>("auto");

  useEffect(() => {
    invoke<boolean>("get_autostart").then(setStartup).catch((e) => console.error("get_autostart failed:", e));
    getRunAsAdmin().then(setRunAsAdminState).catch((e) => console.error("get_run_as_admin failed:", e));
    getWidgetPreferences().then((preferences) => setWidgetVisibility(preferences.visibility_mode)).catch((e) => console.error("get_widget_preferences failed:", e));
  }, []);

  return (
    <>
      <Group title="Geral" rows={6}>
        <Row title="Tema">
          <Segmented<ThemePreference>
            label="Tema"
            value={theme}
            onChange={(next) => { setTheme(next); setThemePreference(next); }}
            options={[{ value: "system", label: "Sistema" }, { value: "light", label: "Claro" }, { value: "dark", label: "Escuro" }]}
          />
        </Row>
        <Row title="Iniciar com o Windows" description={startupError || "Abre em segundo plano, na bandeja."}>
          <Toggle label="Iniciar com o Windows" checked={startup} onChange={(v) => { setStartup(v); setStartupError(""); invoke("set_autostart", { enabled: v }).catch((e) => { setStartupError(String(e)); setStartup(!v); }); }} />
        </Row>
        <Row
          title="Executar como administrador"
          description={runAsAdminError || (runAsAdmin?.enabled && !runAsAdmin.elevated
            ? "Ligado, mas ainda sem efeito. Reinicie o Sonora e confirme o aviso do Windows."
            : "Para colar em aplicativos abertos como administrador.")}
        >
          <Toggle
            label="Executar como administrador"
            checked={runAsAdmin?.enabled ?? false}
            onChange={(v) => {
              setRunAsAdminError("");
              setRunAsAdminState((previous) => ({ elevated: previous?.elevated ?? false, enabled: v }));
              setRunAsAdmin(v).catch((e) => {
                setRunAsAdminState((previous) => ({ elevated: previous?.elevated ?? false, enabled: !v }));
                setRunAsAdminError(String(e?.message ?? e));
              });
            }}
          />
        </Row>
        <Row title="Barra de ditado sempre visível" description="Desligada, ela aparece só enquanto você dita.">
          <Toggle
            label="Barra de ditado sempre visível"
            checked={widgetVisibility === "always"}
            onChange={(v) => {
              const mode: WidgetVisibilityMode = v ? "always" : "auto";
              setWidgetVisibility(mode);
              setWidgetVisibilityMode(mode).then((preferences) => setWidgetVisibility(preferences.visibility_mode)).catch(console.error);
            }}
          />
        </Row>
        <UpdateRows />
      </Group>
      <p className="text-muted">Fechar a janela não encerra o Sonora: ele continua na bandeja do Windows.</p>
    </>
  );
}

/* -------------------------------- Gravação -------------------------------- */

function MicrophoneSettings() {
  const [micTestError, setMicTestError] = useState("");
  const [devices, setDevices] = useState<string[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const { features, update: updateFeatures, error: featuresError } = useFeatures();
  const micReady = features?.mic_ready ?? "after_use";

  useEffect(() => {
    listAudioDevices().then(setDevices).catch((e) => console.error("listAudioDevices failed:", e));
    getInputDevice().then(setSelectedDevice).catch((e) => console.error("getInputDevice failed:", e));
  }, []);

  useEffect(() => {
    if (!isTesting) {
      setMicLevel(0);
      return;
    }
    let active = true;
    let unlisten: (() => void) | null = null;
    onMicTestLevel((level) => { if (active) setMicLevel(level); })
      .then((unsub) => { if (active) unlisten = unsub; else unsub(); })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [isTesting]);

  useEffect(() => () => { stopMicTest().catch(() => {}); }, []);

  const toggleTest = async () => {
    setMicTestError("");
    try {
      if (isTesting) await stopMicTest();
      else await startMicTest();
      setIsTesting(!isTesting);
    } catch (error) {
      setMicTestError(String(error));
    }
  };

  return (
    <Group title="Microfone">
      <Row title="Dispositivo" description="Se sumir, usa o padrão do Windows." htmlFor="microphone-input">
        <Select
          id="microphone-input"
          value={selectedDevice || "default"}
          onChange={async (e) => {
            const value = e.target.value === "default" ? null : e.target.value;
            setSelectedDevice(value);
            await setInputDevice(value);
            setDevices(await listAudioDevices());
          }}
        >
          <option value="default">Padrão do Windows</option>
          {selectedDevice && !devices.includes(selectedDevice) && <option value={selectedDevice}>{selectedDevice} (desconectado)</option>}
          {devices.map((device) => <option key={device} value={device}>{device}</option>)}
        </Select>
      </Row>
      <Row title="Manter pronto" description={featuresError || MIC_READY_HINTS[micReady]}>
        <Segmented<MicReadyMode>
          label="Manter microfone pronto"
          value={micReady}
          onChange={(next) => void updateFeatures({ mic_ready: next })}
          options={[{ value: "off", label: "Desligado" }, { value: "after_use", label: "Após uso" }, { value: "always", label: "Sempre" }]}
        />
      </Row>
      <Row title="Testar" description={micTestError || "Fale algo e veja o nível."}>
        {isTesting && (
          <span className="meter" role="meter" aria-label="Nível do microfone" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(micLevel * 100)}>
            <span style={{ width: `${micLevel * 100}%` }} />
          </span>
        )}
        <Button onClick={() => void toggleTest()}>{isTesting ? "Parar" : "Testar"}</Button>
      </Row>
    </Group>
  );
}

/* ------------------------------- Transcrição ------------------------------- */

const DIRECT_ASSEMBLYAI_MODELS: { id: TranscriptionModel; label: string }[] = [
  { id: "assemblyai-stt-3-7", label: "AssemblyAI-STT-3.7 (assemblyai-stt-3-7)" },
];

const DIRECT_ELEVENLABS_MODELS: { id: TranscriptionModel; label: string }[] = [
  { id: "elevenlabs-scribe-v3", label: "ElevenLabs Scribe v3 (scribe_v3)" },
];

const OPENROUTER_MODELS: { id: TranscriptionModel; label: string }[] = [
  { id: "elevenlabs-scribe-v3", label: "ElevenLabs Scribe v3" },
];

const CUSTOM_MODEL_OPTION = "__custom__";

function TranscricaoTab() {
  const [route, setRoute] = useState<TranscriptionRoute | null>(null);
  const [customDraft, setCustomDraft] = useState("");
  const [customOpen, setCustomOpen] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    getTranscriptionRoute()
      .then((loaded) => {
        setRoute(loaded);
        setCustomDraft(loaded.custom_model ?? "");
        setCustomOpen(loaded.provider === "open-router" && Boolean(loaded.use_custom_model));
      })
      .catch((e) => setStatus({ ok: false, text: String(e) }));
  }, []);

  useEffect(() => {
    if (!status?.ok) return;
    const timer = window.setTimeout(() => setStatus(null), 1800);
    return () => window.clearTimeout(timer);
  }, [status]);

  const persistRoute = (next: TranscriptionRoute) => {
    setRoute(next);
    setTranscriptionRoute(next)
      .then((saved) => {
        setRoute(saved);
        setCustomDraft(saved.custom_model ?? "");
        setCustomOpen(saved.provider === "open-router" && Boolean(saved.use_custom_model));
        setStatus({ ok: true, text: "Salvo" });
      })
      .catch((e) => setStatus({ ok: false, text: String(e) }));
  };

  const saveCustomModel = () => {
    if (!route) return;
    persistRoute({
      ...route,
      provider: "open-router",
      use_custom_model: true,
      custom_model: customDraft.trim(),
    });
  };

  const selectedModelValue = route?.provider === "open-router" && customOpen
    ? CUSTOM_MODEL_OPTION
    : route?.model ?? "assemblyai-stt-3-7";

  const availableModels = route?.provider === "open-router"
    ? OPENROUTER_MODELS
    : route?.provider === "elevenlabs"
      ? DIRECT_ELEVENLABS_MODELS
      : DIRECT_ASSEMBLYAI_MODELS;

  return (
    <>
      <Group title="Transcrição" action={status && <span role="status" className={status.ok ? "text-green" : "min-w-0 truncate text-red"} title={status.text}>{status.text}</span>} rows={2}>
        {route ? (
          <>
            <Row title="Provedor" description="Quem transforma sua fala em texto." htmlFor="route-provider">
              <Select
                id="route-provider"
                value={route.provider}
                onChange={(e) => {
                  const provider = e.target.value as TranscriptionProvider;
                  if (provider === "assemblyai" || provider === "elevenlabs") {
                    setCustomOpen(false);
                    persistRoute({
                      ...route,
                      provider,
                      model: provider === "assemblyai" ? "assemblyai-stt-3-7" : "elevenlabs-scribe-v3",
                      use_custom_model: false,
                    });
                  } else {
                    const nextModel = OPENROUTER_MODELS.some((m) => m.id === route.model)
                      ? route.model
                      : "elevenlabs-scribe-v3";
                    setCustomOpen(false);
                    persistRoute({
                      ...route,
                      provider,
                      model: nextModel,
                      use_custom_model: false,
                    });
                  }
                }}
              >
                <option value="assemblyai">AssemblyAI (API direta)</option>
                <option value="elevenlabs">ElevenLabs (API direta)</option>
                <option value="open-router">OpenRouter</option>
              </Select>
            </Row>
            <Row title="Modelo" description="Se falhar, o Whisper pelo OpenRouter assume." htmlFor="route-model">
              <Select
                id="route-model"
                value={selectedModelValue}
                onChange={(e) => {
                  const value = e.target.value;
                  if (value === CUSTOM_MODEL_OPTION) {
                    setCustomOpen(true);
                    setStatus(null);
                    return;
                  }
                  setCustomOpen(false);
                  persistRoute({
                    ...route,
                    model: value as TranscriptionModel,
                    use_custom_model: false,
                  });
                }}
              >
                {availableModels.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                {route.provider === "open-router" && (
                  <option value={CUSTOM_MODEL_OPTION}>ID customizado do OpenRouter…</option>
                )}
              </Select>
            </Row>
            {route.provider === "open-router" && customOpen && (
              <Row title="ID customizado" description="Como provedor/modelo." htmlFor="route-custom-model">
                <Input
                  id="route-custom-model"
                  className="w-60!"
                  placeholder="openai/whisper-large-v3"
                  value={customDraft}
                  onChange={(e) => setCustomDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      saveCustomModel();
                    }
                  }}
                  spellCheck={false}
                />
                <Button variant="primary" disabled={!customDraft.trim()} onClick={saveCustomModel}>Salvar</Button>
              </Row>
            )}
          </>
        ) : !status && <p className="text-muted">Carregando…</p>}
      </Group>
      <ProvedoresList />
      <p className="text-muted">As chaves ficam neste computador, protegidas pela sua conta do Windows.</p>
    </>
  );
}

/* ------------------------------- Provedores ------------------------------- */

type KeyId = "assemblyai" | "elevenlabs" | "openrouter";

const PROVIDERS: { id: KeyId; name: string; placeholder: string; usedBy: string }[] = [
  { id: "assemblyai", name: "AssemblyAI", placeholder: "Chave da AssemblyAI", usedBy: "Transcrição direta com AssemblyAI-STT-3.7" },
  { id: "elevenlabs", name: "ElevenLabs", placeholder: "Chave da ElevenLabs", usedBy: "Transcrição direta com ElevenLabs Scribe v3" },
  { id: "openrouter", name: "OpenRouter", placeholder: "sk-or-v1-…", usedBy: "Scribe v3, IDs customizados, reserva Whisper, comando de voz e retrato" },
];

function ProvedoresList() {
  const [keys, setKeys] = useState<Record<KeyId, string[]>>({ assemblyai: [], elevenlabs: [], openrouter: [] });
  const [visible, setVisible] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState<KeyId | null>(null);
  const [saved, setSaved] = useState<KeyId | null>(null);
  const [error, setError] = useState("");
  const [managing, setManaging] = useState<KeyId | null>(null);

  useEffect(() => {
    getApiKeys()
      .then((k) => setKeys({ assemblyai: k.assemblyai ?? [], elevenlabs: k.elevenlabs ?? [], openrouter: k.openrouter ?? [] }))
      .catch(console.error);
  }, []);

  const save = async (id: KeyId) => {
    setSaving(id);
    setError("");
    try {
      const current = await getApiKeys();
      await saveApiKeys({ ...current, [id]: keys[id] });
      const stored = await getApiKeys();
      setKeys((draft) => ({ ...draft, [id]: stored[id] ?? [] }));
      setVisible({});
      setSaved(id);
      window.setTimeout(() => setSaved((c) => (c === id ? null : c)), 2000);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(null);
    }
  };

  return (
    <Group title="Chaves de API" rows={3} fixed={managing !== null}>
      {error && <ErrorState>{error}</ErrorState>}
      {PROVIDERS.map((provider) => {
        const count = keys[provider.id].filter((key) => key.trim()).length;
        const isManaging = managing === provider.id;
        const list = keys[provider.id].length ? keys[provider.id] : [""];
        const setList = (next: string[]) => setKeys((current) => ({ ...current, [provider.id]: next }));
        return (
          <Fragment key={provider.id}>
            <Row title={provider.name} description={provider.usedBy} open={isManaging}>
              <span className={saved === provider.id ? "text-green" : "text-muted"} role={saved === provider.id ? "status" : undefined}>
                {saved === provider.id ? "Salvo" : count ? `${count} ${count === 1 ? "chave" : "chaves"}` : "Sem chave"}
              </span>
              <Button onClick={() => setManaging(isManaging ? null : provider.id)} aria-expanded={isManaging} aria-label={`${isManaging ? "Fechar" : count ? "Gerenciar" : "Adicionar"} chaves: ${provider.name}`}>
                {isManaging ? "Fechar" : count ? "Gerenciar" : "Adicionar"}
              </Button>
            </Row>
            {isManaging && (
              <div className="space-y-2 border-b border-line pb-4 last:border-0">
                {list.map((key, index) => {
                  const visibilityKey = `${provider.id}-${index}`;
                  return (
                    <div key={visibilityKey} className="flex gap-2">
                      <div className="relative flex-1">
                        <Input
                          name={`${provider.id}-api-key-${index + 1}`}
                          type={visible[visibilityKey] ? "text" : "password"}
                          placeholder={key.startsWith("stored:") ? "Protegida. Digite para substituir." : provider.placeholder}
                          value={key.startsWith("stored:") ? "" : key}
                          onChange={(event) => setList(list.map((item, itemIndex) => (itemIndex === index ? event.target.value : item)))}
                          spellCheck={false}
                          className="pr-9"
                          aria-label={`Chave ${index + 1} de ${provider.name}`}
                        />
                        <button type="button" className="absolute right-0 top-0 grid h-8 w-8 place-items-center rounded-md text-muted hover:text-ink" onClick={() => setVisible((current) => ({ ...current, [visibilityKey]: !current[visibilityKey] }))} aria-label={visible[visibilityKey] ? "Ocultar chave" : "Mostrar chave"}>
                          {visible[visibilityKey] ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                        </button>
                      </div>
                      <Button variant="danger" onClick={() => setList(keys[provider.id].filter((_, itemIndex) => itemIndex !== index))} aria-label={`Remover chave ${index + 1} de ${provider.name}`}>Remover</Button>
                    </div>
                  );
                })}
                <div className="flex justify-between">
                  <Button onClick={() => setList([...list, ""])}>Outra chave</Button>
                  <Button variant="primary" disabled={saving !== null} onClick={() => save(provider.id)}>{saving === provider.id ? "Salvando…" : "Salvar"}</Button>
                </div>
              </div>
            )}
          </Fragment>
        );
      })}
    </Group>
  );
}

/* ------------------------------- Vocabulário ------------------------------ */

function VocabularioTab() {
  const [terms, setTerms] = useState<VocabularyTerm[]>([]);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [suggestions, setSuggestions] = useState<CorrectionEvent[]>([]);

  useEffect(() => {
    getVocabulary().then(setTerms).catch((e) => setError(String(e))).finally(() => setLoading(false));
    getVocabularySuggestions().then(setSuggestions).catch(console.error);
  }, []);

  const resolveSuggestion = (id: string, accept: boolean) => {
    resolveVocabularySuggestion(id, accept)
      .then(async () => {
        setSuggestions((items) => items.filter((item) => item.id !== id));
        if (accept) setTerms(await getVocabulary());
      })
      .catch((e) => setError(String(e)));
  };

  const persist = async (next: VocabularyTerm[]): Promise<boolean> => {
    setSaving(true);
    setError("");
    try {
      setTerms(await setVocabulary(next));
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const typed = query.trim();
  const matches = terms.map((term, index) => ({ term, index })).filter(({ term }) => term.canonical.toLowerCase().includes(typed.toLowerCase()));
  const canAdd = Boolean(typed) && !saving && !loading && !terms.some((term) => term.canonical === typed);
  const suggestion = suggestions[0];

  const add = async () => {
    if (canAdd && await persist([...terms, { canonical: typed }])) setQuery("");
  };
  const saveEdit = async () => {
    if (!editing || saving) return;
    const canonical = editing.text.trim();
    const changed = canonical && canonical !== terms[editing.index]?.canonical;
    if (!changed || await persist(terms.map((term, index) => (index === editing.index ? { canonical } : term)))) setEditing(null);
  };

  return (
    <>
      <Group title="Vocabulário" action={!loading && <span className="text-muted">{terms.length} {terms.length === 1 ? "termo" : "termos"}</span>} fixed>
        <p className="text-muted">Nomes e termos que o Sonora deve escrever exatamente assim. Clique em um para corrigir.</p>
        <form className="mt-3 flex gap-2" onSubmit={(event) => { event.preventDefault(); void add(); }}>
          <Input id="vocabulary-term" type="search" placeholder="Buscar ou adicionar termo" aria-label="Buscar ou adicionar termo" value={query} onChange={(event) => setQuery(event.target.value)} spellCheck={false} />
          <Button type="submit" variant="primary" disabled={!canAdd}>Adicionar</Button>
        </form>
      </Group>
      {error && <ErrorState>{error}</ErrorState>}
      {suggestion && !typed && (
        <section className="suggestion" aria-label="Sugestão das suas correções">
          <div className="min-w-0">
            <p className="wrap-break-word"><span className="text-muted">{suggestion.before}</span> → <strong className="font-semibold">{suggestion.after}</strong></p>
            <p className="text-muted">Você corrigiu {suggestion.count} vezes.{suggestions.length > 1 && ` Mais ${suggestions.length - 1} para ver.`}</p>
          </div>
          <div className="row-controls">
            <Button variant="ghost" onClick={() => resolveSuggestion(suggestion.id, false)}>Ignorar</Button>
            <Button onClick={() => resolveSuggestion(suggestion.id, true)}>Adicionar</Button>
          </div>
        </section>
      )}
      {loading ? <p className="text-muted">Carregando…</p> : matches.length === 0 ? (
        <p className="text-muted">{typed ? "Nenhum termo parecido. Aperte Enter para adicionar este." : "Nenhum termo ainda."}</p>
      ) : (
        <ul className="terms">
          {matches.map(({ term, index }) => (
            <li key={`${term.canonical}-${index}`}>
              {editing?.index === index ? (
                <Input
                  autoFocus
                  aria-label={`Corrigir ${term.canonical}`}
                  value={editing.text}
                  spellCheck={false}
                  onChange={(event) => setEditing({ index, text: event.target.value })}
                  onBlur={() => void saveEdit()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void saveEdit();
                    if (event.key === "Escape") setEditing(null);
                  }}
                />
              ) : (
                <button type="button" className="min-w-0 flex-1 cursor-text break-all py-1.5 text-left" title="Clique para corrigir" onClick={() => setEditing({ index, text: term.canonical })}>{term.canonical}</button>
              )}
              <Button variant="quiet" className="-mr-3" disabled={saving} aria-label={`Remover ${term.canonical}`} onClick={() => { if (window.confirm(`Remover “${term.canonical}” do vocabulário?`)) void persist(terms.filter((_, i) => i !== index)); }}>Remover</Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
