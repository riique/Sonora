import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/Button";
import { Disclosure, ErrorState, Group, Row } from "../components/ui/Surface";
import { Toggle } from "../components/ui/Toggle";
import { generateAiVoiceProfile, setAiVoiceProfileEnabled, type InsightsResponse } from "../lib/tauri";
import { formatInsightNumber as number, voiceProfileRemainingWords } from "./insights-utils";

function shortPortrait(text: string) {
  if (text.length <= 320) return text;
  const sentences = text.match(/[^.!?]+[.!?]+(?:\s|$)/g);
  const first = sentences?.slice(0, 2).join("").trim();
  return first && first.length <= 360 ? first : `${text.slice(0, 300).replace(/\s+\S*$/, "")}…`;
}

function microphoneAdvice(audio: InsightsResponse["audio"]): string {
  if ((audio.clipping_ratio ?? 0) > 0.01) return "Algumas gravações têm picos de volume. Tente afastar um pouco o microfone.";
  if (audio.estimated_snr_db != null && audio.estimated_snr_db < 12) return "Há ruído de fundo nas gravações. Um lugar mais silencioso pode ajudar.";
  if (audio.lufs_median != null && audio.lufs_median < -28) return "Sua voz chega baixinha ao microfone. Se o ditado funciona bem, não precisa mudar nada.";
  return "A posição do microfone está funcionando bem.";
}

/** Page "Sua voz": portrait, habits and the optional AI profile. */
export function VoiceInsights({ data, reload }: { data: InsightsResponse; reload: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!confirm) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = dialog.current;
    element?.showModal();
    element?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => { element?.close(); previous?.focus(); };
  }, [confirm]);

  const toggleProfile = async (enabled: boolean) => {
    setSaving(true); setError(null);
    try { await setAiVoiceProfileEnabled(enabled); await reload(); }
    catch { setError("Não foi possível salvar a preferência. Tente novamente."); }
    finally { setSaving(false); }
  };
  const generate = async () => {
    setConfirm(false); setBusy(true); setError(null);
    try { await generateAiVoiceProfile(); await reload(); }
    catch { setError("Não foi possível criar seu retrato. Confira a chave do OpenRouter em Ajustes, Transcrição, e tente novamente."); }
    finally { setBusy(false); }
  };
  const profile = data.profile;
  const evidence = data.voice_evidence;
  const portrait = profile?.personal_portrait?.summary || profile?.archetype.description || profile?.description || "";
  const excerpt = shortPortrait(portrait);
  const title = profile?.archetype.title || profile?.title || "Seu jeito de falar vai aparecer aqui";
  const patterns = [
    ...(profile?.personal_portrait?.distinctive_habits ?? []),
    ...(profile?.communication_patterns.length ? profile.communication_patterns : evidence.linguistic_patterns),
  ].filter((item, index, all) => item.confidence >= .4 && all.findIndex((other) => other.title === item.title) === index).slice(0, 3);
  const remaining = voiceProfileRemainingWords(data.profile_progress_words, data.profile_required_words);
  const audio = data.audio;
  const measures: [string, number | null | undefined, string, number][] = [
    ["Volume estimado", audio.lufs_median, "LUFS", 1],
    ["Nível médio", audio.rms_dbfs_median, "dBFS", 1],
    ["Picos", audio.peak_dbfs_median, "dBFS", 1],
    ["Sinal e ruído", audio.estimated_snr_db, "dB", 1],
    ["Frequência da voz", audio.median_f0_hz, "Hz", 0],
    ["Pausas", audio.average_pause_ms, "ms", 0],
  ];

  return (
    <>
      <Group title="Seu retrato" fixed>
        <p className="wrap-break-word text-[15px] leading-6">
          <strong className="font-semibold">{title}{/[.!?…]$/.test(title) ? "" : "."}</strong>{" "}
          {excerpt || (data.profile_generation_ready
            ? "Você já tem ditados suficientes para criar um pequeno retrato do seu jeito de se expressar."
            : "Continue ditando no dia a dia. As expressões e os hábitos que se repetem na sua fala aparecem aqui.")}
        </p>
        {portrait !== excerpt && <div className="mt-2"><Disclosure title="Ler o retrato completo"><p className="wrap-break-word text-[15px] leading-6">{portrait}</p></Disclosure></div>}
      </Group>
      {error && <ErrorState>{error}</ErrorState>}
      {patterns.length > 0 && (
        <Group title="Seus hábitos">
          {patterns.map((item) => <Row key={item.title} title={item.title} description={item.description} />)}
        </Group>
      )}
      <Group title="Retrato com IA" rows={data.profile_enabled ? 2 : 1}>
        <Row title="Escrever com IA" description="Envia só estatísticas e termos filtrados. Você confirma a cada vez.">
          <Toggle checked={data.profile_enabled} disabled={saving || busy} onChange={toggleProfile} label="Escrever o retrato com IA" />
        </Row>
        {data.profile_enabled && (
          <Row
            title={profile ? "Atualizar retrato" : "Criar retrato"}
            description={<span id="voice-profile-progress" aria-live="polite">
              {busy ? "O novo retrato aparece aqui quando estiver pronto."
                : data.profile_generation_ready ? "Você já pode criar um novo."
                : remaining === 1 ? "Falta 1 palavra ditada." : `Faltam ${number(remaining)} palavras ditadas.`}
            </span>}
          >
            <Button variant={data.profile_generation_ready && !busy ? "primary" : "secondary"} disabled={busy || !data.profile_generation_ready} aria-describedby="voice-profile-progress" onClick={() => setConfirm(true)}>
              {busy ? "Criando…" : profile ? "Atualizar" : "Criar"}
            </Button>
          </Row>
        )}
      </Group>
      {audio.analyzed_sessions > 0 && (
        <Disclosure title="Medições do microfone">
          <p>{microphoneAdvice(audio)}</p>
          <div className="mt-1">
            {measures.map(([label, value, unit, digits]) => value != null && <Row key={label} title={label}>{number(value, digits)} {unit}</Row>)}
          </div>
        </Disclosure>
      )}

      {confirm && (
        <dialog ref={dialog} className="dialog" aria-labelledby="voice-confirm-title" aria-describedby="voice-confirm-description" onCancel={() => setConfirm(false)} onClose={() => setConfirm(false)}>
          <h2 id="voice-confirm-title" className="text-[20px] font-semibold leading-7">Criar seu retrato com IA?</h2>
          <p id="voice-confirm-description" className="mt-3">O Sonora envia estatísticas e termos filtrados. Gravações e transcrições completas ficam no computador.</p>
          <p className="mt-3 text-muted">Usa sua chave do OpenRouter e pode ter custo. Modelo: <span className="wrap-break-word">meta/muse-spark-1.3-contributor</span>.</p>
          <div className="mt-6 flex justify-end gap-2">
            <Button onClick={() => setConfirm(false)}>Cancelar</Button>
            <Button variant="primary" onClick={() => void generate()}>Criar retrato</Button>
          </div>
        </dialog>
      )}
    </>
  );
}
