import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AudioPlayer } from "../components/AudioPlayer";
import { PronunciationEvaluation } from "../components/PronunciationEvaluation";
import { Button } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import { Menu } from "../components/ui/Menu";
import { Disclosure, ErrorState } from "../components/ui/Surface";
import { appliedSummary, entryCostUsd, formatUsd } from "../lib/applied";
import { clockTime, dayKey, dayLabel, entryStamp, parseEntryDate } from "../lib/format";
import {
  evaluatePronunciation,
  getHistoryDetail,
  getHistoryPage,
  revealHistoryAudio,
  retryTranscription,
  undoAiEdit,
  type HistoryEntry,
  type PipelineRun,
} from "../lib/tauri";
import { FirstUse } from "./FirstUse";
import { InterruptedAudio, useRecoveryAudio } from "./RecoveryView";
import { StorageCleanup } from "./StorageCleanup";
import { TranscricaoView } from "./TranscricaoView";

const PAGE_SIZE = 50;

type Panel = "upload" | "recovery" | "cleanup";

function productModeLabel(mode: string | null | undefined): string | null {
  if (!mode) return null;
  return ({
    "ultra-fast": "Ultrarrápido",
    "fast-accurate": "Rápido e preciso",
    precise: "Preciso",
    "ultra-precise": "Ultrapreciso",
  } as Record<string, string>)[mode] ?? mode;
}

function formatHistoryForClipboard(items: HistoryEntry[]): string {
  return items
    .filter((item) => !item.is_error && item.text.trim())
    .map((item, index) => {
      const model = item.model?.trim() || item.engine?.trim() || "Não informado";
      const pipeline = productModeLabel(item.mode) || "Legado";
      const stages = item.stages?.split(",").map((stage) => stage.trim()).filter(Boolean).join(" → ");
      return [
        `=== Transcrição ${index + 1} ===`,
        `Data: ${item.date}`,
        `Modelo: ${model}`,
        `Pipeline: ${pipeline}`,
        ...(stages ? [`Etapas: ${stages}`] : []),
        "",
        item.text.trim(),
      ].join("\n");
    })
    .join("\n\n");
}

function milliseconds(value: number | null | undefined): string {
  if (value == null) return "Desconhecido";
  return value < 1000 ? `${value} ms` : `${(value / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 2 })} s`;
}

function costLabel(run: PipelineRun): string {
  const cost = run.usage?.cost;
  if (!cost || cost.kind === "unknown" || cost.amount_usd == null) return "Desconhecido";
  const origin = cost.kind === "actual" ? "real" : "estimado";
  return `$${cost.amount_usd.toFixed(6)} (${origin})`;
}

function transcriptRows(run: PipelineRun): Array<[string, string]> {
  const labels: Array<[keyof PipelineRun["transcript"], string]> = [
    ["raw", "Bruta"],
    ["refined", "Refinada"],
    ["formatted", "Formatada"],
    ["delivered", "Entregue"],
    ["user_corrected", "Corrigida por você"],
  ];
  return labels.flatMap(([key, label]) => {
    const value = run.transcript?.[key];
    return value == null ? [] : [[label, value] as [string, string]];
  });
}

const RUN_STATUS: Record<string, string> = { success: "Concluída", partial: "Parcial", failed: "Falhou", running: "Em andamento" };

function PipelineInspector({ entry }: { entry: HistoryEntry }) {
  const runs = entry.pipeline_runs ?? [];
  if (!runs.length) return <p className="mt-6 text-muted">Este ditado é antigo e não guardou os detalhes técnicos.</p>;
  return (
    <section className="mt-6 space-y-6 border-t border-line pt-4" aria-label="Detalhes técnicos">
      {runs.map((run, runIndex) => {
        const versions = transcriptRows(run);
        const finalAttempt = [...(run.attempts ?? [])].reverse().find((attempt) => attempt.status === "success");
        return (
          <div key={run.id}>
            <h3 className="text-[15px] font-semibold leading-6">{runs.length > 1 ? `Execução ${runIndex + 1}` : "Detalhes técnicos"}</h3>
            <dl className="mt-1">
              {[
                ["Situação", RUN_STATUS[run.status] ?? run.status],
                ["Tempo total", milliseconds(run.timings?.total_ms)],
                ["Provedor", finalAttempt?.provider || "Desconhecido"],
                ["Modelo", finalAttempt?.model || entry.model || entry.engine],
                ["Reserva usada", run.fallback?.used ? (run.fallback.reason ? `Sim: ${run.fallback.reason}` : "Sim") : "Não"],
                ["Tokens", run.usage?.total_tokens?.toString() || "Desconhecido"],
                ["Custo", costLabel(run)],
              ].map(([label, value]) => (
                <div key={label} className="flex justify-between gap-6 border-b border-line py-2">
                  <dt className="flex-none text-muted">{label}</dt>
                  <dd className="min-w-0 wrap-break-word text-right">{value}</dd>
                </div>
              ))}
            </dl>
            {versions.length > 0 && (
              <div className="mt-4">
                <Disclosure title="Versões do texto" open>
                  <dl className="space-y-3">
                    {versions.map(([label, value]) => (
                      <div key={label}>
                        <dt className="text-muted">{label}</dt>
                        <dd className="whitespace-pre-wrap wrap-break-word">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </Disclosure>
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}

/** Model, time and cost in one line under the player. */
function entrySummary(entry: HistoryEntry): string {
  const cost = entryCostUsd(entry);
  return [
    entry.model?.trim() || entry.engine?.trim(),
    entry.latency_ms ? `${(entry.latency_ms / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s` : "",
    cost != null ? formatUsd(cost) : "",
  ].filter(Boolean).join(" · ");
}

export function DitadosView() {
  const recovery = useRecoveryAudio();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [offset, setOffset] = useState(0);
  const [total, setTotal] = useState(0);
  const generation = useRef(0);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<HistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  /** `null` follows the newest dictation. */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState<Record<string, boolean>>({});
  const [evaluationOpen, setEvaluationOpen] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const list = useRef<HTMLDivElement | null>(null);

  const setEntryError = (id: string, message: string) => setErrors((current) => ({ ...current, [id]: message }));

  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const page = await getHistoryPage(query, offset);
      if (request !== generation.current) return;
      setItems(page.items);
      setTotal(page.total);
      setErrors((current) => ({ ...current, load: "" }));
    } catch (error) {
      setErrors((current) => ({ ...current, load: `Não foi possível carregar o histórico: ${String(error)}` }));
    } finally {
      setLoading(false);
    }
  }, [query, offset]);

  useEffect(() => {
    void refresh();
    const unlistenPromise = listen("transcription-saved", () => void refresh());
    return () => {
      void unlistenPromise.then((unlisten) => unlisten());
    };
  }, [refresh]);

  const inspect = async (entry: HistoryEntry) => {
    setSelectedId(entry.id);
    if (detailsOpen[entry.id]) {
      setDetailsOpen((current) => ({ ...current, [entry.id]: false }));
      return;
    }
    try {
      const detail = await getHistoryDetail(entry.id);
      setItems((current) => current.map((item) => (item.id === entry.id ? detail : item)));
      setDetailsOpen((current) => ({ ...current, [entry.id]: true }));
    } catch (e) {
      setEntryError(entry.id, String(e));
    }
  };

  const showCopied = (id: string) => {
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((current) => (current === id ? null : current)), 1500);
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      showCopied(id);
    } catch {
      setEntryError(id, "Não foi possível copiar.");
    }
  };

  const saveEdit = async () => {
    if (!editing) return;
    const { id, text: editDraft } = editing;
    try {
      await invoke("update_history_text", { id, text: editDraft });
      setItems((current) => current.map((item) => (item.id === id ? { ...item, text: editDraft, words: editDraft.trim() ? editDraft.trim().split(/\s+/).length : 0, is_error: false, error_message: null } : item)));
      setEditing(null);
    } catch (error) {
      setEntryError(id, String(error));
    }
  };

  // Work on a dictation keeps it open even if a newer one arrives meanwhile.
  const retry = async (id: string) => {
    setSelectedId(id);
    setBusyId(id);
    try {
      await retryTranscription(id);
      await refresh();
    } catch (error) {
      setEntryError(id, String(error));
    } finally {
      setBusyId(null);
    }
  };

  const undo = async (entry: HistoryEntry, version: "raw" | "refined") => {
    try {
      const outcome = await undoAiEdit(entry.id, version);
      if (outcome === "copied_to_clipboard") showCopied(entry.id);
    } catch (error) {
      setEntryError(entry.id, String(error));
    }
  };

  const evaluate = async (entry: HistoryEntry) => {
    setSelectedId(entry.id);
    if (entry.evaluation) {
      setEvaluationOpen((current) => ({ ...current, [entry.id]: !current[entry.id] }));
      return;
    }
    setBusyId(entry.id);
    try {
      const evaluation = await evaluatePronunciation(entry.id);
      setItems((current) => current.map((item) => (item.id === entry.id ? { ...item, evaluation } : item)));
      setEvaluationOpen((current) => ({ ...current, [entry.id]: true }));
    } catch (error) {
      setEntryError(entry.id, String(error));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (id: string) => {
    if (!window.confirm("Excluir de vez esta transcrição e o áudio dela?")) return;
    try {
      await invoke("delete_history_entry", { id });
      // Keeps the reading pane next to where the deleted one was.
      const index = items.findIndex((item) => item.id === id);
      setSelectedId(index > 0 ? (items[index + 1] ?? items[index - 1]).id : null);
      setItems((current) => current.filter((item) => item.id !== id));
      setTotal((current) => Math.max(0, current - 1));
    } catch (error) {
      setEntryError(id, String(error));
    }
  };

  const copyAll = async () => {
    const text = formatHistoryForClipboard(items);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Transcrições desta página copiadas.");
    } catch {
      setNotice("Não foi possível copiar as transcrições.");
    }
    window.setTimeout(() => setNotice(""), 2400);
  };

  const clearAll = async () => {
    if (!window.confirm("Apagar de vez todo o histórico e os áudios salvos? Não dá para desfazer.")) return;
    try {
      await invoke("clear_history");
      setItems([]);
      setTotal(0);
    } catch (error) {
      await refresh();
      setErrors((current) => ({ ...current, load: String(error) }));
    }
  };

  const entry = items.find((item) => item.id === selectedId) ?? items[0];
  const firstUse = !loading && !errors.load && !query && offset === 0 && total === 0;

  const select = (index: number) => {
    setPanel(null);
    setSelectedId(offset === 0 && index === 0 ? null : items[index].id);
  };

  const moveSelection = (event: React.KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>(".take") ?? []);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = index + (event.key === "ArrowDown" ? 1 : -1);
    if (index < 0 || !buttons[next]) return;
    event.preventDefault();
    buttons[next].focus();
    select(next);
  };

  const changePage = (next: number) => {
    setOffset(next);
    setSelectedId(null);
    list.current?.scrollTo({ top: 0 });
  };

  // Group the page by calendar day; the day header replaces a date on every row.
  const groups: { key: string; label: string; entries: [HistoryEntry, number][] }[] = [];
  items.forEach((item, index) => {
    const date = parseEntryDate(item.date);
    const key = date ? dayKey(date) : item.date;
    const last = groups[groups.length - 1];
    if (last?.key === key) last.entries.push([item, index]);
    else groups.push({ key, label: date ? dayLabel(date) : item.date, entries: [[item, index]] });
  });

  return (
    <div className="takes">
      <section className="take-list" aria-label="Ditados">
        <header>
          <Input
            type="search"
            aria-label="Buscar ditados"
            placeholder="Buscar"
            value={query}
            disabled={firstUse}
            onChange={(event) => {
              setOffset(0);
              setSelectedId(null);
              setQuery(event.target.value);
            }}
          />
        </header>

        <div className="take-scroll" ref={list} onKeyDown={moveSelection} aria-busy={loading}>
          {errors.load && (
            <div className="px-3 py-1">
              <ErrorState>{errors.load}</ErrorState>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button onClick={() => void refresh()}>Tentar de novo</Button>
                <Button
                  onClick={() => {
                    if (!window.confirm("Guardar uma cópia do histórico e descartar só a última gravação incompleta?")) return;
                    invoke("repair_history_journal")
                      .then(() => refresh())
                      .catch((error) => setErrors((current) => ({ ...current, load: String(error) })));
                  }}
                >
                  Reparar histórico
                </Button>
              </div>
            </div>
          )}
          {!items.length && !errors.load && (
            <p className="px-3 py-1 text-muted">{loading ? "Carregando…" : query ? "Nada encontrado. Tente outro trecho da fala." : "Seus ditados aparecem aqui."}</p>
          )}
          {groups.map((group) => (
            <section key={group.key} aria-label={group.label}>
              <h2>{group.label}</h2>
              <ul>
                {group.entries.map(([item, index]) => {
                  const date = parseEntryDate(item.date);
                  return (
                    <li key={item.id}>
                      <button type="button" className="take" aria-current={!panel && item === entry ? "true" : undefined} onClick={() => select(index)}>
                        <span className="text-muted">{date ? clockTime(date) : ""}</span>
                        <span className={"line-clamp-2 wrap-break-word " + (item.is_error ? "text-red" : "")}>{item.is_error ? "Falha na transcrição" : item.text || "Sem texto"}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {total > PAGE_SIZE && (
            <nav aria-label="Páginas de ditados" className="mt-3 px-3">
              <p className="text-muted" aria-live="polite">{offset + 1} a {Math.min(offset + items.length, total)} de {total.toLocaleString("pt-BR")}</p>
              <div className="mt-2 flex gap-2">
                <Button disabled={offset === 0} onClick={() => changePage(Math.max(0, offset - PAGE_SIZE))}>Mais novos</Button>
                <Button disabled={offset + PAGE_SIZE >= total} onClick={() => changePage(offset + PAGE_SIZE)}>Mais antigos</Button>
              </div>
            </nav>
          )}
        </div>

        <footer>
          {notice ? <p role="status" className="px-3 text-muted">{notice}</p> : (
            <Button variant="quiet" aria-expanded={panel === "upload"} onClick={() => setPanel("upload")}>Transcrever arquivo</Button>
          )}
          <Menu
            label="Mais opções da lista"
            side="top"
            variant="btn-quiet"
            actions={[
              { label: "Copiar esta página", onSelect: () => void copyAll(), disabled: !items.some((item) => !item.is_error && item.text.trim()) },
              { label: `Gravações interrompidas (${recovery.items.length})`, onSelect: () => setPanel("recovery"), hidden: !recovery.items.length },
              { label: "Liberar espaço", onSelect: () => setPanel("cleanup") },
              { label: "Limpar histórico", onSelect: () => void clearAll(), danger: true, disabled: !items.length },
            ]}
          />
        </footer>
      </section>

      <section className="reading" aria-label={panel ? undefined : "Texto do ditado"}>
        {panel === "upload" ? <TranscricaoView onClose={() => setPanel(null)} />
          : panel === "cleanup" ? <StorageCleanup onClose={() => setPanel(null)} />
          : panel === "recovery" ? <InterruptedAudio items={recovery.items} refresh={recovery.refresh} onClose={() => setPanel(null)} onRecovered={() => void refresh()} />
          : firstUse ? <FirstUse />
          : entry ? renderEntry(entry)
          : null}
      </section>
    </div>
  );

  function renderEntry(entry: HistoryEntry) {
    const isError = Boolean(entry.is_error);
    const hasAudio = Boolean(entry.audio_path);
    const isBusy = busyId === entry.id;
    const isEditing = editing?.id === entry.id;
    const latestRun = entry.pipeline_runs?.[entry.pipeline_runs.length - 1];
    const applied = appliedSummary(entry);
    const summary = entrySummary(entry);
    return (
      <>
        <header className="reading-head">
          <p className="min-w-0 truncate text-muted">
            {isBusy ? <span role="status">Processando…</span> : <>{entryStamp(entry.date)}{!isError && ` · ${entry.words} ${entry.words === 1 ? "palavra" : "palavras"}`}</>}
          </p>
          <div className="flex flex-none gap-2">
            {isEditing ? (
              <>
                <Button onClick={() => setEditing(null)}>Cancelar</Button>
                <Button variant="primary" onClick={() => void saveEdit()}>Salvar</Button>
              </>
            ) : (
              <>
                {isError
                  ? hasAudio && <Button variant="primary" disabled={busyId !== null} onClick={() => void retry(entry.id)}>Tentar de novo</Button>
                  : <Button variant="primary" onClick={() => void copyText(entry.id, entry.text)}>{copiedId === entry.id ? "Copiado" : "Copiar"}</Button>}
                {!isError && <Button onClick={() => { setSelectedId(entry.id); setEditing({ id: entry.id, text: entry.text }); }}>Editar</Button>}
                <Menu
                  label="Mais ações do ditado"
                  actions={[
                    { label: "Transcrever de novo", onSelect: () => void retry(entry.id), hidden: !hasAudio || isError, disabled: busyId !== null },
                    { label: entry.evaluation ? (evaluationOpen[entry.id] ? "Ocultar pronúncia" : "Ver pronúncia") : "Avaliar pronúncia", onSelect: () => void evaluate(entry), hidden: !hasAudio || isError, disabled: busyId !== null },
                    { label: "Voltar à versão bruta", onSelect: () => void undo(entry, "raw"), hidden: isError || !latestRun?.transcript?.raw },
                    { label: "Voltar à versão refinada", onSelect: () => void undo(entry, "refined"), hidden: isError || !latestRun?.transcript?.refined },
                    { label: "Mostrar áudio na pasta", onSelect: () => void revealHistoryAudio(entry.id).catch((error) => setEntryError(entry.id, String(error))), hidden: !hasAudio },
                    { label: detailsOpen[entry.id] ? "Ocultar detalhes técnicos" : "Detalhes técnicos", onSelect: () => void inspect(entry) },
                    { label: "Excluir", onSelect: () => void remove(entry.id), danger: true },
                  ]}
                />
              </>
            )}
          </div>
        </header>

        {isEditing ? (
          <div className="min-h-0">
            <textarea autoFocus className="reading-editor" aria-label="Editar texto" value={editing.text} onChange={(event) => setEditing({ id: entry.id, text: event.target.value })} />
          </div>
        ) : (
          <div key={entry.id} className="reading-body" tabIndex={-1}>
            {isError ? (
              <>
                <h1 className="text-[20px] font-semibold leading-7 text-red">Falha na transcrição</h1>
                <p className="mt-2 wrap-break-word">{entry.error_message || "Não foi possível processar o áudio."}</p>
                {hasAudio && <p className="mt-1 text-muted">O áudio está guardado: dá para tentar de novo sem repetir a fala.</p>}
              </>
            ) : <p className="reading-text">{entry.text}</p>}
            {applied.length > 0 && (
              <ul className="mt-4 text-muted" aria-label="O que foi aplicado">
                {applied.map((item) => <li key={item.label}>{item.label}{item.detail && `: ${item.detail}`}</li>)}
              </ul>
            )}
            {entry.error_message && !isError && <p role="status" className="mt-4 text-red">{entry.error_message} Use Copiar para entregar o texto sem transcrever de novo.</p>}
            {errors[entry.id] && <div className="mt-4"><ErrorState>{errors[entry.id]}</ErrorState></div>}
            {evaluationOpen[entry.id] && entry.evaluation && <PronunciationEvaluation markdown={entry.evaluation} />}
            {detailsOpen[entry.id] && <PipelineInspector entry={entry} />}
          </div>
        )}

        {(hasAudio || summary) && (
          <footer className="player">
            {hasAudio && <AudioPlayer key={entry.id} id={entry.id} path={entry.audio_path} durationMs={entry.duration_ms} onError={(message) => setEntryError(entry.id, message)} />}
            {summary && <p className={"truncate text-muted" + (hasAudio ? " mt-1.5" : "")} title={summary}>{summary}</p>}
          </footer>
        )}
      </>
    );
  }
}
