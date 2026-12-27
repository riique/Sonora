import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), listeners: new Map<string, Set<(event: unknown) => void>>() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, callback: (event: unknown) => void) => {
    const set = bridge.listeners.get(name) ?? new Set();
    set.add(callback);
    bridge.listeners.set(name, set);
    return () => set.delete(callback);
  }),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ isMaximized: async () => false, onResized: async () => () => {} }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.0.0" }));

import App from "../../src/App";
import { RecordingStatus } from "../../src/components/TopBar";
import { DitadosView } from "../../src/views/DitadosView";

const entry = (id: string, text: string, extra = {}) => ({ id, date: "2026-01-02 14:32:00", words: text.split(" ").length, engine: "Scribe v3", text, audio_path: `C:/synthetic/${id}.wav`, duration_ms: 21_000, ...extra });
const ROUTE = { provider: "elevenlabs", model: "elevenlabs-scribe-v3", use_custom_model: false, custom_model: "" };

let host: HTMLDivElement;
let root: Root;
let items: ReturnType<typeof entry>[];
let commands: Record<string, (args: Record<string, unknown>) => unknown>;

const button = (label: string) => [...host.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent) === label || item.textContent === label)!;
const click = (target: HTMLElement) => act(async () => target.click());
const reading = () => host.querySelector(".reading")!.textContent;
const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const saved = () => act(async () => bridge.listeners.get("transcription-saved")?.forEach((callback) => callback({ payload: null })));

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  items = [entry("a", "Primeiro texto"), entry("b", "Segundo texto"), entry("c", "", { is_error: true, error_message: "Provedor fora do ar" })];
  commands = {
    get_history_page: () => ({ items, total: items.length, next_offset: null, total_words: 4 }),
    list_recovery_audio: () => [],
    list_audio_devices: () => [],
    get_shortcuts: () => ({ toggle: "Control+B", cancel: "Control+Q", command: "", hold_to_talk: false }),
    get_shortcut_errors: () => [],
    get_recording_status: () => ({ generation: 0, revision: 0, phase: "idle", recording: false, busy: false }),
    get_transcription_route: () => ROUTE,
    get_api_keys: () => ({ assemblyai: [], elevenlabs: [], openrouter: [] }),
    save_api_keys: () => undefined,
    set_transcription_route: (args) => args.route,
  };
  bridge.listeners.clear();
  bridge.invoke.mockReset();
  bridge.invoke.mockImplementation(async (name: string, args = {}) => commands[name]?.(args) ?? null);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test("the newest dictation opens first and follows new ones until another is picked", async () => {
  await act(async () => root.render(<DitadosView />));
  expect(reading()).toContain("Primeiro texto");
  items = [entry("novo", "Texto recém-chegado"), ...items];
  await saved();
  expect(reading()).toContain("Texto recém-chegado");
  await click(host.querySelectorAll<HTMLButtonElement>(".take")[2]);
  expect(reading()).toContain("Segundo texto");
  items = [entry("outro", "Mais um texto"), ...items];
  await saved();
  expect(reading()).toContain("Segundo texto");
});

test("a dictation being edited stays open when a new one arrives, and saves the draft", async () => {
  await act(async () => root.render(<DitadosView />));
  await click(button("Editar"));
  await type(host.querySelector("textarea")!, "Texto corrigido por mim");
  items = [entry("novo", "Texto recém-chegado"), ...items];
  await saved();
  expect(host.querySelector("textarea")?.value).toBe("Texto corrigido por mim");
  await click(button("Salvar"));
  expect(bridge.invoke).toHaveBeenCalledWith("update_history_text", { id: "a", text: "Texto corrigido por mim" });
  expect(host.querySelector("textarea")).toBeNull();
  expect(reading()).toContain("Texto corrigido por mim");
});

test("a failed dictation explains itself and offers a retry instead of copy", async () => {
  await act(async () => root.render(<DitadosView />));
  await click(host.querySelectorAll<HTMLButtonElement>(".take")[2]);
  expect(reading()).toContain("Provedor fora do ar");
  expect(button("Copiar")).toBeUndefined();
  await click(button("Tentar de novo"));
  expect(bridge.invoke).toHaveBeenCalledWith("retry_transcription", { id: "c" });
});

test("deleting asks first and moves to the next dictation", async () => {
  await act(async () => root.render(<DitadosView />));
  await click(host.querySelectorAll<HTMLButtonElement>(".take")[1]);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await click(button("Mais ações do ditado"));
  await click(button("Excluir"));
  expect(bridge.invoke.mock.calls.map(([name]) => name)).not.toContain("delete_history_entry");
  confirm.mockReturnValue(true);
  await click(button("Mais ações do ditado"));
  await click(button("Excluir"));
  expect(bridge.invoke).toHaveBeenCalledWith("delete_history_entry", { id: "b" });
  expect(reading()).toContain("Falha na transcrição");
});

test("first use asks for the missing key and switches to its provider", async () => {
  items = [];
  await act(async () => root.render(<DitadosView />));
  expect(reading()).toContain("Falta uma chave para começar");
  await click(button("OpenRouter"));
  await type(host.querySelector<HTMLInputElement>('input[type="password"]')!, "chave-sintetica");
  await click(button("Salvar"));
  expect(bridge.invoke).toHaveBeenCalledWith("save_api_keys", { payload: { assemblyai: [], elevenlabs: [], openrouter: ["chave-sintetica"] } });
  expect(bridge.invoke).toHaveBeenCalledWith("set_transcription_route", { route: { ...ROUTE, provider: "open-router" } });
  expect(reading()).toContain("Dite em qualquer aplicativo");
  expect(reading()).not.toContain("Cole sua chave");
});

test("first use never asks for a key that already exists", async () => {
  items = [];
  commands.get_api_keys = () => ({ assemblyai: [], elevenlabs: ["stored:1"], openrouter: [] });
  await act(async () => root.render(<DitadosView />));
  expect(host.querySelector('input[type="password"]')).toBeNull();
  expect(reading()).toContain("ElevenLabs Scribe v3 via ElevenLabs");
});

test("a shortcut owned by another program is announced and leads to its setting", async () => {
  commands.get_shortcut_errors = () => ["Control+B"];
  await act(async () => root.render(<App />));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Ctrl + B está em uso por outro programa");
  await click(button("Trocar atalho"));
  expect(host.querySelector(".page-nav [aria-current]")?.textContent).toBe("Gravação");
});

test("the top bar says what the shortcut does in each recording state", async () => {
  await act(async () => root.render(<RecordingStatus onAir="off" />));
  expect(host.textContent).toBe("ProntoCtrlB");
  await act(async () => root.render(<RecordingStatus onAir="live" />));
  expect(host.textContent).toContain("Gravando0:00CtrlBencerra");
  await act(async () => root.render(<RecordingStatus onAir="standby" />));
  expect(host.textContent).toBe("Transcrevendo…CtrlQcancela");
});
