import { useEffect, useState } from "react";
import { Button } from "../components/ui/Button";
import { formatBytes } from "../lib/format";
import { getReclaimableSpace, reclaimSpace, type ReclaimableSpace } from "../lib/tauri";

const count = (value: number, one: string, many: string) => `${value.toLocaleString("pt-BR")} ${value === 1 ? one : many}`;

/** One line per kind of file, only for what exists. */
export function cleanupLines(space: ReclaimableSpace): string[] {
  const lines: string[] = [];
  if (space.duplicate_recordings > 0) {
    lines.push(`${count(space.duplicate_recordings, "cópia repetida", "cópias repetidas")} de ditados que já têm o áudio salvo (${formatBytes(space.duplicate_bytes)})`);
  }
  if (space.discarded_recordings > 0) {
    lines.push(`${count(space.discarded_recordings, "gravação", "gravações")} de ditados excluídos ou cancelados (${formatBytes(space.discarded_bytes)})`);
  }
  if (space.deleted_entries > 0) {
    lines.push(`Texto de ${count(space.deleted_entries, "ditado que você já excluiu", "ditados que você já excluiu")}`);
  }
  if (space.leftover_bytes > 0) {
    lines.push(`Arquivos de recursos que não existem mais (${formatBytes(space.leftover_bytes)})`);
  }
  return lines;
}

/** Shows what can be deleted and only deletes after an explicit confirmation. */
export function StorageCleanup({ onClose }: { onClose: () => void }) {
  const [space, setSpace] = useState<ReclaimableSpace | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "deleting" | "done">("loading");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    getReclaimableSpace()
      .then((next) => { if (active) { setSpace(next); setState("ready"); } })
      .catch((failure) => { if (active) { setError(String(failure)); setState("ready"); } });
    return () => { active = false; };
  }, []);

  const lines = space ? cleanupLines(space) : [];
  const total = space ? space.duplicate_bytes + space.discarded_bytes + space.leftover_bytes : 0;

  const confirm = async () => {
    setState("deleting");
    setError("");
    try {
      setSpace(await reclaimSpace());
      setState("done");
    } catch (failure) {
      setError(String(failure));
      setState("ready");
    }
  };

  return (
    <section className="mb-8 animate-fade-in border-y border-line py-4" aria-labelledby="cleanup-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="cleanup-title" className="text-[13px] font-medium text-ink">Liberar espaço</h2>
          <p className="mt-0.5 max-w-[64ch] text-[12.5px] text-muted" role="status">
            {state === "loading" && "Verificando os arquivos…"}
            {state === "deleting" && "Apagando…"}
            {state === "done" && `Pronto: ${formatBytes(total)} liberados.`}
            {state === "ready" && !error && (lines.length ? "Isto será apagado de vez. Os ditados do histórico continuam com o áudio deles." : "Não há nada para apagar.")}
          </p>
        </div>
        <div className="flex gap-1.5">
          {state !== "done" && lines.length > 0 && (
            <Button size="sm" variant="primary" disabled={state !== "ready"} onClick={() => void confirm()}>
              Apagar {total > 0 ? formatBytes(total) : "agora"}
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={state === "deleting"} onClick={onClose}>Fechar</Button>
        </div>
      </div>
      {state !== "done" && lines.length > 0 && (
        <ul className="mt-3 list-disc space-y-1 pl-5 text-[12.5px] text-strong">
          {lines.map((line) => <li key={line}>{line}</li>)}
        </ul>
      )}
      {space && space.kept_recordings > 0 && (
        <p className="mt-3 text-[12.5px] text-muted">
          {count(space.kept_recordings, "gravação fica guardada: é o único áudio do ditado dela.", "gravações ficam guardadas: são o único áudio dos ditados delas.")}
        </p>
      )}
      {error && <p className="mt-3 text-[12.5px] text-live" role="alert">{error}</p>}
    </section>
  );
}
