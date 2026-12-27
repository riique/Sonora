import { useEffect, useState } from "react";
import { getShortcuts, type ShortcutConfig } from "./tauri";

const CHANGED = "sonora:shortcuts-changed";

export const DEFAULT_SHORTCUTS: ShortcutConfig = { toggle: "Control+B", cancel: "Control+Q", command: "Control+Shift+B", hold_to_talk: false };

/** Tells every open view that the global shortcuts were just saved. */
export function announceShortcuts() {
  window.dispatchEvent(new Event(CHANGED));
}

/** Runs now and again whenever the shortcuts change. */
export function useShortcutsChange(callback: () => void) {
  useEffect(() => {
    callback();
    window.addEventListener(CHANGED, callback);
    return () => window.removeEventListener(CHANGED, callback);
  }, [callback]);
}

export function useShortcuts(): ShortcutConfig {
  const [shortcuts, setShortcuts] = useState(DEFAULT_SHORTCUTS);
  const [load] = useState(() => () => { getShortcuts().then((next) => { if (next) setShortcuts(next); }).catch(() => {}); });
  useShortcutsChange(load);
  return shortcuts;
}
