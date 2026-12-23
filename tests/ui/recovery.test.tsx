import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
const bridge = vi.hoisted(() => ({ invoke: vi.fn(), open: vi.fn(), drop: undefined as undefined | ((event: unknown) => void), listeners: new Map<string, (event: unknown) => void>() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async (name: string, callback: (event: unknown) => void) => { bridge.listeners.set(name, callback); return () => bridge.listeners.delete(name); }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: bridge.open, save: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async (callback: (event: unknown) => void) => { bridge.drop = callback; return () => { bridge.drop = undefined; }; } }) }));
import { InterruptedAudio, useRecoveryAudio } from "../../src/views/RecoveryView";
import { TranscricaoView } from "../../src/views/TranscricaoView";
import { InicioView } from "../../src/views/InicioView";
import { StorageCleanup } from "../../src/views/StorageCleanup";
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  bridge.invoke.mockReset(); bridge.open.mockReset(); bridge.listeners.clear();
});
test("upload keeps the admitted file stable while processing and exposes cancellation", async () => {
  let complete!: (text: string) => void;
  bridge.open.mockResolvedValue("C:/synthetic/first.wav");
  bridge.invoke.mockImplementation((command: string) => command === "transcribe_file" ? new Promise<string>((resolve) => { complete = resolve; }) : Promise.resolve());
  await act(async () => root.render(<TranscricaoView />));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-describedby="upload-formats"]')!.click());
  await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Transcrever arquivo")!.click());
  await act(async () => bridge.drop?.({ payload: { type: "drop", paths: ["C:/synthetic/second.wav"] } }));
  expect(host.textContent).toContain("first.wav"); expect(host.textContent).not.toContain("second.wav");
  expect(host.textContent).toContain("Cancelar transcrição");
  expect(bridge.invoke.mock.calls.filter(([name]) => name === "transcribe_file")).toHaveLength(1);
  await act(async () => complete("Texto sintético"));
  expect(host.textContent).toContain("Texto sintético");
});
test("file dialog failure becomes visible", async () => {
  bridge.open.mockRejectedValue(new Error("synthetic dialog failure"));
  await act(async () => root.render(<TranscricaoView />));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-describedby="upload-formats"]')!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("synthetic dialog failure");
});
test("home shows the single transcription route and quick shortcuts", async () => {
  bridge.invoke.mockImplementation(async (command: string) => ({
    get_history_page: { items: [], total: 0, total_words: 0 },
    get_transcription_route: { provider: "assemblyai", model: "assemblyai-stt-3-7", use_custom_model: false, custom_model: "" },
    get_shortcuts: { toggle: "Control+B", cancel: "Control+Q" },
    get_recording_status: { phase: "idle", recording: false, revision: 0 },
  }[command]));
  await act(async () => root.render(<InicioView onNavigate={() => {}} />));
  expect(host.querySelectorAll("select")).toHaveLength(0);
  expect(host.textContent).toContain("AssemblyAI-STT-3.7 via AssemblyAI");
  expect(host.textContent).toContain("Pronto para ditar");
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
function RecoveryHarness({ onRecovered }: { onRecovered?: () => void }) {
  const recovery = useRecoveryAudio();
  const [open, setOpen] = React.useState(true);
  if (!recovery.items.length && !open) return null;
  return (
    <div>
      <span data-testid="count">{recovery.items.length}</span>
      {open && <InterruptedAudio items={recovery.items} refresh={recovery.refresh} onClose={() => setOpen(false)} onRecovered={onRecovered} />}
    </div>
  );
}
test("interrupted recordings report an empty list", async () => {
  bridge.invoke.mockImplementation(async (name: string) => { if (name === "list_recovery_audio") return []; throw new Error(`Unexpected command: ${name}`); });
  await act(async () => root.render(<RecoveryHarness />));
  expect(host.querySelector('[data-testid="count"]')?.textContent).toBe("0");
  expect(host.textContent).toContain("Nenhuma gravação pendente.");
});
test("interrupted recordings can be retranscribed from the history menu panel", async () => {
  let pending = [{ id: "recovery-synthetic", bytes: 2 * 1048576 }];
  bridge.invoke.mockImplementation(async (name: string) => {
    if (name === "list_recovery_audio") return pending;
    if (name === "retry_recovery_audio") { pending = []; return "texto"; }
    throw new Error(`Unexpected command: ${name}`);
  });
  const recovered = vi.fn();
  await act(async () => root.render(<RecoveryHarness onRecovered={recovered} />));
  expect(host.textContent).toContain("1 gravação interrompida");
  await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Retranscrever")!.click());
  expect(recovered).toHaveBeenCalled();
  expect(bridge.invoke.mock.calls.some(([name]) => name === "retry_recovery_audio")).toBe(true);
});
test("dismissing all interrupted recordings closes the panel", async () => {
  let pending = [{ id: "recovery-a", bytes: 1048576 }, { id: "recovery-b", bytes: 1048576 }];
  bridge.invoke.mockImplementation(async (name: string) => {
    if (name === "list_recovery_audio") return pending;
    if (name === "dismiss_all_recovery_audio") { const n = pending.length; pending = []; return n; }
    throw new Error(`Unexpected command: ${name}`);
  });
  await act(async () => root.render(<RecoveryHarness />));
  expect(host.textContent).toContain("2 gravações interrompidas");
  await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Dispensar todas")!.click());
  expect(bridge.invoke.mock.calls.some(([name]) => name === "dismiss_all_recovery_audio")).toBe(true);
  expect(host.textContent).not.toContain("gravações interrompidas");
});
test("cleanup lists what goes away and deletes only after confirmation", async () => {
  const space = { duplicate_recordings: 2, duplicate_bytes: 3 * 1024 ** 3, deleted_entries: 1, discarded_recordings: 0, discarded_bytes: 0, leftover_bytes: 0, kept_recordings: 5 };
  bridge.invoke.mockResolvedValue(space);
  await act(async () => root.render(<StorageCleanup onClose={() => {}} />));
  expect(host.textContent).toContain("2 cópias repetidas");
  expect(host.textContent).toContain("5 gravações ficam guardadas");
  expect(bridge.invoke.mock.calls.map(([name]) => name)).not.toContain("reclaim_space");
  await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === "Apagar 3 GB")!.click());
  expect(bridge.invoke.mock.calls.filter(([name]) => name === "reclaim_space")).toHaveLength(1);
  expect(host.textContent).toContain("3 GB liberados");
});
test("home warns when another program owns the dictation shortcut", async () => {
  bridge.invoke.mockImplementation(async (command: string) => ({
    get_history_page: { items: [], total: 0, total_words: 0 },
    get_transcription_route: { provider: "assemblyai", model: "assemblyai-stt-3-7", use_custom_model: false, custom_model: "" },
    get_shortcuts: { toggle: "Control+B", cancel: "Control+Q" },
    get_shortcut_errors: ["Control+B"],
  }[command]));
  await act(async () => root.render(<InicioView onNavigate={() => {}} />));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Ctrl + B está em uso por outro programa");
});
