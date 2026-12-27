import { useEffect, useState } from "react";
import { Button } from "../components/ui/Button";
import { KbdCombo, shortcutKeys } from "../components/ui/Kbd";
import { ErrorState, Group, Row, Segmented } from "../components/ui/Surface";
import { getShortcuts, setShortcuts, type ShortcutConfig } from "../lib/tauri";
import { announceShortcuts, DEFAULT_SHORTCUTS } from "../lib/useShortcuts";

type BindId = "toggle" | "cancel" | "command";
type RecordStyle = "toggle" | "hold";

const BIND_META: { id: BindId; title: string; description: string }[] = [
  {
    id: "toggle",
    title: "Ditar",
    description: "Cola o texto onde está o cursor.",
  },
  {
    id: "command",
    title: "Comando de voz",
    description: "Diga o que fazer com o texto selecionado. Sem seleção, escreve o que você pedir.",
  },
  { id: "cancel", title: "Cancelar", description: "Descarta a gravação sem colar nada." },
];

function eventToShortcut(event: React.KeyboardEvent): string | null {
  const modifiers: string[] = [];
  if (event.ctrlKey) modifiers.push("Control");
  if (event.altKey) modifiers.push("Alt");
  if (event.shiftKey) modifiers.push("Shift");
  if (event.metaKey) modifiers.push("Super");
  const key = event.key;
  if (["Control", "Alt", "Shift", "Meta", "Dead"].includes(key)) return null;
  let main = "";
  if (/^[a-zA-Z]$/.test(key)) main = key.toUpperCase();
  else if (/^[0-9]$/.test(key)) main = key;
  else if (/^F([1-9]|1[0-2])$/.test(key)) main = key;
  else main = ({ " ": "Space", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Enter: "Enter", Tab: "Tab", Backspace: "Backspace", ",": "Comma", ".": "Period", "/": "Slash", ";": "Semicolon" } as Record<string, string>)[key] ?? "";
  if (!main || (modifiers.length === 0 && !/^F([1-9]|1[0-2])$/.test(main))) return null;
  return [...modifiers, main].join("+");
}

/** Global shortcut capture rows, shown in Ajustes › Gravação. */
export function ShortcutSettings() {
  const [config, setConfig] = useState<ShortcutConfig>(DEFAULT_SHORTCUTS);
  const [capturing, setCapturing] = useState<BindId | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getShortcuts().then(setConfig).catch((loadError) => console.error("get_shortcuts failed:", loadError));
  }, []);

  const handleKeyDown = async (bind: BindId, event: React.KeyboardEvent<HTMLInputElement>) => {
    event.preventDefault();
    if (event.key === "Escape") {
      setCapturing(null);
      return;
    }
    const combo = eventToShortcut(event);
    if (!combo) {
      setError("Use ao menos um modificador com a tecla, ou uma tecla de função.");
      return;
    }
    await save({ ...config, [bind]: combo });
  };

  const save = async (next: ShortcutConfig) => {
    setSaving(true);
    setError("");
    try {
      setConfig(await setShortcuts(next));
      setCapturing(null);
      announceShortcuts();
    } catch (saveError) {
      setError(typeof saveError === "string" ? saveError : String(saveError));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Group title="Atalhos" rows={4}>
      {error && <ErrorState>{error}</ErrorState>}
      <Row title="Modo de gravação" description={config.hold_to_talk ? "Segure enquanto fala e solte para colar." : "Aperte para começar e de novo para terminar."}>
        <Segmented<RecordStyle>
          label="Modo de gravação"
          value={config.hold_to_talk ? "hold" : "toggle"}
          onChange={(style) => void save({ ...config, hold_to_talk: style === "hold" })}
          options={[{ value: "toggle", label: "Apertar" }, { value: "hold", label: "Segurar" }]}
        />
      </Row>
      {BIND_META.map((binding) => {
        const isCapturing = capturing === binding.id;
        const combo = config[binding.id];
        const capture = () => { setError(""); setCapturing(binding.id); };
        return (
          <Row key={binding.id} title={binding.title} description={binding.description}>
            {isCapturing ? (
              <>
                <input
                  autoFocus
                  readOnly
                  aria-label={`Capturar novo atalho para ${binding.title}`}
                  onKeyDown={(event) => void handleKeyDown(binding.id, event)}
                  onBlur={() => setCapturing(null)}
                  value="Pressione as teclas…"
                  className="field w-44 text-center"
                />
                <Button onMouseDown={(event) => event.preventDefault()} onClick={() => setCapturing(null)}>Cancelar</Button>
              </>
            ) : combo ? (
              <>
                {binding.id === "command" && <Button variant="quiet" disabled={saving} onClick={() => void save({ ...config, command: "" })}>Desativar</Button>}
                <KbdCombo keys={shortcutKeys(combo)} />
                <Button disabled={saving} onClick={capture} aria-label={`Alterar atalho: ${binding.title}`}>Alterar</Button>
              </>
            ) : <Button disabled={saving} onClick={capture}>Definir atalho</Button>}
          </Row>
        );
      })}
    </Group>
  );
}
