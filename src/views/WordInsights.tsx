import { useState, type ReactNode } from "react";
import { Button } from "../components/ui/Button";
import { Disclosure, ErrorState, Group, Row } from "../components/ui/Surface";
import { addInsightCorrectionToVocabulary, type InsightsResponse } from "../lib/tauri";
import { formatInsightNumber as number } from "./insights-utils";

const LEARNING = "Ainda aprendendo";
const quoted = (value?: string | null) => (value ? `“${value}”` : LEARNING);

/** Page "Palavras": expressions, topics and what to try next. */
export function WordInsights({ data, reload, period }: { data: InsightsResponse; reload: () => Promise<void>; period?: ReactNode }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { language, profile, voice_evidence: evidence } = data;
  const signature = profile && Object.values(profile.signature).some(Boolean) ? profile.signature : evidence.signature_candidates;
  const topics = (profile?.recurring_topics.length ? profile.recurring_topics : evidence.recurring_topics).slice(0, 3);
  const experiment = profile?.suggested_experiments?.find((item) => item.confidence >= 0.4);
  const correction = language.most_corrected;

  const addVocabulary = async () => {
    if (!correction) return;
    setSaving(true);
    setError(null);
    try {
      await addInsightCorrectionToVocabulary(correction.before, correction.after);
      await reload();
    } catch {
      setError("Não foi possível adicionar a palavra. Tente de novo.");
    } finally {
      setSaving(false);
    }
  };

  const facts: [string, string][] = [
    ["Expressão que é sua", quoted(signature.catchphrase || signature.phrase || language.most_used_phrase?.label)],
    ["Palavra frequente", signature.content_word || language.most_used_content_word?.label || LEARNING],
    ["Como costuma começar", quoted(signature.opener)],
    ["Para ligar ideias", quoted(signature.connector)],
    ["Assuntos que voltam", topics.map((topic) => topic.title).join(", ") || LEARNING],
    ["Variedade de palavras", language.vocabulary_variety_label || LEARNING],
  ];

  return (
    <>
      <Group title="Suas palavras" action={period} rows={facts.length}>
        {facts.map(([label, value]) => (
          <div key={label} className="row">
            <h3 className="flex-none">{label}</h3>
            <p className="min-w-0 wrap-break-word text-right">{value}</p>
          </div>
        ))}
      </Group>
      {error && <ErrorState>{error}</ErrorState>}
      {(experiment || correction) && (
        <Group title="Para melhorar">
          {experiment && <Row title={experiment.title} description={experiment.description} />}
          {correction && (
            <Row title={<><span className="text-muted">{correction.before}</span> → {correction.after}</>} description="Correção que se repete.">
              {correction.in_vocabulary
                ? <span className="text-muted">Já está no vocabulário</span>
                : <Button disabled={saving} onClick={() => void addVocabulary()}>{saving ? "Adicionando…" : "Adicionar ao vocabulário"}</Button>}
            </Row>
          )}
        </Group>
      )}
      {language.fillers.length > 0 && (
        <Disclosure title="Palavras de apoio">
          <p className="text-muted">Acompanham sua fala. Não são erros.</p>
          {language.fillers.map((item) => <Row key={item.phrase} title={`“${item.phrase}”`}>{number(item.per_1000_words, 1)} a cada mil palavras</Row>)}
        </Disclosure>
      )}
    </>
  );
}
