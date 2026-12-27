import { useEffect, useState } from "react";
import { Button } from "./ui/Button";
import {
  installUpdate,
  onUpdateReady,
  onVocabularySuggestion,
  resolveVocabularySuggestion,
  type CorrectionEvent,
  type UpdateInfo,
} from "../lib/tauri";

type Notice =
  | { kind: "update"; id: string; info: UpdateInfo }
  | { kind: "vocabulary"; id: string; event: CorrectionEvent };

/**
 * Quiet, non-modal notices in the main window: a downloaded update and a
 * repeated correction that can become vocabulary. They wait for the user and
 * never steal focus.
 */
export function Notices() {
  const [notices, setNotices] = useState<Notice[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);

  useEffect(() => {
    const subscriptions = [
      onUpdateReady((info) =>
        setNotices((current) => [
          ...current.filter((notice) => notice.kind !== "update"),
          { kind: "update", id: `update-${info.available ?? "ready"}`, info },
        ]),
      ),
      onVocabularySuggestion((event) =>
        setNotices((current) =>
          current.some((notice) => notice.id === event.id)
            ? current
            : [...current, { kind: "vocabulary", id: event.id, event }],
        ),
      ),
    ];
    return () => {
      subscriptions.forEach((subscription) => subscription.then((unlisten) => unlisten()).catch(() => {}));
    };
  }, []);

  const dismiss = (id: string) => setNotices((current) => current.filter((notice) => notice.id !== id));

  const run = async (id: string, action: () => Promise<void>) => {
    setBusy(id);
    setError(null);
    try {
      await action();
      dismiss(id);
    } catch (actionError) {
      setError({ id, message: String(actionError) });
    } finally {
      setBusy(null);
    }
  };

  if (notices.length === 0) return null;

  return (
    <div className="notices" role="region" aria-label="Avisos" aria-live="polite">
      {notices.map((notice) => (
        <article key={notice.id} className="notice">
          {notice.kind === "update" ? (
            <>
              <h2 className="font-semibold">Sonora {notice.info.available} está pronta</h2>
              <p className="text-muted">Reinicie agora ou deixe para a próxima vez que abrir.</p>
            </>
          ) : (
            <>
              <h2 className="font-semibold">Adicionar “{notice.event.after}” ao vocabulário?</h2>
              <p className="text-muted">Você corrigiu “{notice.event.before}” {notice.event.count} vezes.</p>
            </>
          )}
          {error?.id === notice.id && <p className="mt-1 text-red" role="alert">{error.message}</p>}
          <div className="mt-4 flex gap-2">
            {notice.kind === "update" ? (
              <Button variant="primary" disabled={busy === notice.id} onClick={() => run(notice.id, installUpdate)}>
                {busy === notice.id ? "Reiniciando…" : "Reiniciar"}
              </Button>
            ) : (
              <>
                <Button variant="primary" disabled={busy === notice.id} onClick={() => run(notice.id, () => resolveVocabularySuggestion(notice.event.id, true))}>Adicionar</Button>
                <Button variant="ghost" disabled={busy === notice.id} onClick={() => run(notice.id, () => resolveVocabularySuggestion(notice.event.id, false))}>Não sugerir</Button>
              </>
            )}
            <Button variant="quiet" onClick={() => dismiss(notice.id)}>Depois</Button>
          </div>
        </article>
      ))}
    </div>
  );
}
