export function KbdCombo({ keys }: { keys: string[] }) {
  return (
    <span className="inline-flex flex-none gap-1" role="img" aria-label={keys.join(" mais ")}>
      {keys.map((key, index) => <kbd key={`${key}-${index}`} className="kbd">{key}</kbd>)}
    </span>
  );
}

export function shortcutKeys(shortcut: string): string[] {
  const labels: Record<string, string> = { Control: "Ctrl", CommandOrControl: "Ctrl", Alt: "Alt", Shift: "Shift", Super: "Win", Meta: "Win" };
  return shortcut.split("+").map((key) => labels[key] ?? key);
}
