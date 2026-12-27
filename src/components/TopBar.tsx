import { useCallback, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { getShortcutErrors } from "../lib/tauri";
import { useShortcuts, useShortcutsChange } from "../lib/useShortcuts";
import { formatClock, useElapsed, type OnAirState } from "../recording/useOnAir";
import type { ViewKey } from "../views";
import { Button } from "./ui/Button";
import { KbdCombo, shortcutKeys } from "./ui/Kbd";

const TABS: { key: ViewKey; label: string }[] = [
  { key: "ditados", label: "Ditados" },
  { key: "insights", label: "Insights" },
  { key: "ajustes", label: "Ajustes" },
];

/**
 * Replaces the native title bar (`decorations: false`). Empty areas carry
 * `data-tauri-drag-region`, so dragging moves the window and a double click
 * maximizes it.
 */
export function TopBar({ current, onSelect, onAir }: { current: ViewKey; onSelect: (view: ViewKey) => void; onAir: OnAirState }) {
  return (
    <header className="topbar" data-tauri-drag-region>
      <span className="brand" data-tauri-drag-region>Sonora</span>
      <nav className="tabs" aria-label="Navegação principal">
        {TABS.map((tab) => (
          <button key={tab.key} type="button" data-label={tab.label} aria-current={current === tab.key ? "page" : undefined} onClick={() => onSelect(tab.key)}>
            {tab.label}
          </button>
        ))}
      </nav>
      <RecordingStatus onAir={onAir} />
      <WindowControls />
    </header>
  );
}

export function RecordingStatus({ onAir }: { onAir: OnAirState }) {
  const shortcuts = useShortcuts();
  const elapsed = useElapsed(onAir);
  const toggle = <KbdCombo keys={shortcutKeys(shortcuts.toggle)} />;
  return (
    <div className="status" data-tauri-drag-region>
      <span role="status" className={onAir === "live" ? "flex items-center gap-2 text-red" : undefined}>
        {onAir === "live" && <span className="h-2 w-2 rounded-full bg-red" aria-hidden />}
        {{ off: "Pronto", live: "Gravando", standby: "Transcrevendo…" }[onAir]}
      </span>
      {onAir === "live" && <span className="text-red" role="timer" aria-label="Tempo de gravação">{formatClock(elapsed)}</span>}
      {onAir === "off" && toggle}
      {onAir === "live" && (shortcuts.hold_to_talk ? <span>solte para colar</span> : <>{toggle}<span>encerra</span></>)}
      {onAir === "standby" && <><KbdCombo keys={shortcutKeys(shortcuts.cancel)} /><span>cancela</span></>}
    </div>
  );
}

/** Says when another program owns one of the global shortcuts. */
export function ShortcutWarning({ onFix }: { onFix: () => void }) {
  const [blocked, setBlocked] = useState<string[]>([]);
  const load = useCallback(() => {
    getShortcutErrors().then((next) => setBlocked(next ?? [])).catch(() => {});
  }, []);
  useShortcutsChange(load);
  if (!blocked.length) return null;
  return (
    <div className="strip" role="alert">
      <p>
        {blocked.map((value) => shortcutKeys(value).join(" + ")).join(" e ")} {blocked.length === 1 ? "está em uso por outro programa e não funciona" : "estão em uso por outros programas e não funcionam"} no Sonora.
      </p>
      <Button onClick={onFix}>Trocar atalho</Button>
    </div>
  );
}

function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  const appWindow = getCurrentWindow();

  // Also follows Aero Snap and keyboard shortcuts.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let mounted = true;
    (async () => {
      try {
        setMaximized(await appWindow.isMaximized());
        const dispose = await appWindow.onResized(async () => setMaximized(await appWindow.isMaximized()));
        if (mounted) unlisten = dispose;
        else dispose();
      } catch {
        // Running outside of Tauri (plain `vite dev` in the browser).
      }
    })();
    return () => {
      mounted = false;
      unlisten?.();
    };
  }, [appWindow]);

  return (
    <div className="window-controls">
      <button type="button" aria-label="Minimizar" title="Minimizar" onClick={() => void appWindow.minimize()}><Minus strokeWidth={1.5} aria-hidden /></button>
      <button type="button" aria-label={maximized ? "Restaurar" : "Maximizar"} title={maximized ? "Restaurar" : "Maximizar"} onClick={() => void appWindow.toggleMaximize()}>
        {maximized ? <Copy className="h-3.5 w-3.5 -scale-x-100" strokeWidth={1.5} aria-hidden /> : <Square className="h-3 w-3" strokeWidth={1.75} aria-hidden />}
      </button>
      <button type="button" className="close" aria-label="Fechar" title="Fechar" onClick={() => void appWindow.close()}><X strokeWidth={1.5} aria-hidden /></button>
    </div>
  );
}
