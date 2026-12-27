import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Button } from "../components/ui/Button";

export interface RecoveryAudio { id: string; bytes: number }

/** Interrupted recordings (the app closed, or the microphone or disk failed). */
export function useRecoveryAudio() {
  const [items, setItems] = useState<RecoveryAudio[]>([]);

  const refresh = useCallback(() => {
    invoke<RecoveryAudio[]>("list_recovery_audio").then(setItems).catch(() => setItems([]));
  }, []);

  useEffect(() => {
    refresh();
    const pending = ["transcription-saved", "capture-error"].map((name) => listen(name, refresh));
    return () => { pending.forEach((p) => void p.then((dispose) => dispose())); };
  }, [refresh]);

  return { items, refresh };
}

/**
 * Gravações que não chegaram ao histórico. Abre na área de leitura, a partir do
 * menu "Mais" da lista de ditados.
 */
export function InterruptedAudio({
  items,
  refresh,
  onClose,
  onRecovered,
}: {
  items: RecoveryAudio[];
  refresh: () => void;
  onClose: () => void;
  onRecovered?: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");

  const retry = async (id: string) => {
    if (busy) return;
    setBusy(id);
    setMessage("");
    try {
      await invoke("retry_recovery_audio", { id });
      setMessage("Áudio recuperado no histórico.");
      onRecovered?.();
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const dismissAll = async () => {
    if (busy) return;
    setBusy("__all__");
    setMessage("");
    try {
      await invoke<number>("dismiss_all_recovery_audio");
      onClose();
    } catch (e) {
      setMessage(String(e));
    } finally {
      setBusy(null);
      refresh();
    }
  };

  return (
    <>
      <header className="reading-head">
        <h1 className="min-w-0 truncate font-semibold">{items.length === 1 ? "1 gravação interrompida" : `${items.length} gravações interrompidas`}</h1>
        <div className="flex flex-none gap-2">
          {items.length > 0 && (
            <Button disabled={busy !== null} onClick={() => void dismissAll()}>
              {busy === "__all__" ? "Dispensando…" : "Dispensar todas"}
            </Button>
          )}
          <Button onClick={onClose}>Fechar</Button>
        </div>
      </header>
      <div className="reading-body">
        <p>O áudio foi guardado, mas não chegou a virar texto.</p>
        <p className="text-muted">Dispensar só tira da lista, sem apagar o áudio.</p>
        {message && <p role="status" className="mt-4">{message}</p>}
        {items.length > 0 ? (
          <ul className="mt-4 border-t border-line">
            {items.map((audio) => (
              <li key={audio.id} className="flex items-center justify-between gap-4 border-b border-line py-2">
                <span className="min-w-0 break-all">{audio.id} <span className="text-muted">{(audio.bytes / 1048576).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB</span></span>
                <Button disabled={busy !== null} onClick={() => void retry(audio.id)}>{busy === audio.id ? "Transcrevendo…" : "Transcrever"}</Button>
              </li>
            ))}
          </ul>
        ) : <p className="mt-4 text-muted">Nenhuma gravação pendente.</p>}
      </div>
    </>
  );
}
