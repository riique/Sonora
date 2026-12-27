import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
import { ConfiguracoesView } from "../../src/views/ConfiguracoesView";

let host: HTMLDivElement;
let root: Root;
let stored: { canonical: string }[];
const shown = () => [...host.querySelectorAll(".terms li")].map((item) => item.querySelector("button")!.textContent);
const type = (field: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});
const add = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  stored = [{ canonical: "Tauri" }, { canonical: "WebView2" }];
  bridge.invoke.mockReset();
  bridge.invoke.mockImplementation(async (name: string, args: Record<string, unknown> = {}) => {
    if (name === "get_vocabulary") return stored;
    if (name === "get_vocabulary_suggestions") return [];
    if (name === "set_vocabulary") return (stored = Object.values(args)[0] as typeof stored);
    return null;
  });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<ConfiguracoesView tab="vocabulario" />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test("one field searches the list and adds what is missing", async () => {
  const field = host.querySelector<HTMLInputElement>("#vocabulary-term")!;
  await type(field, "web");
  expect(shown()).toEqual(["WebView2"]);
  await type(field, "Tauri");
  expect(add().disabled).toBe(true);
  await type(field, "Vite");
  await act(async () => add().click());
  expect(stored.map((term) => term.canonical)).toEqual(["Tauri", "WebView2", "Vite"]);
  expect(field.value).toBe("");
  expect(shown()).toHaveLength(3);
});

test("clicking a term corrects it in place and Escape gives up", async () => {
  const open = () => act(async () => host.querySelector<HTMLButtonElement>(".terms li button")!.click());
  const key = (name: string) => act(async () => { host.querySelector(".terms input")!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true })); });
  await open();
  await type(host.querySelector<HTMLInputElement>(".terms input")!, "Errado");
  await key("Escape");
  expect(stored[0].canonical).toBe("Tauri");
  expect(shown()[0]).toBe("Tauri");
  await open();
  await type(host.querySelector<HTMLInputElement>(".terms input")!, "Tauri 2");
  await key("Enter");
  expect(stored.map((term) => term.canonical)).toEqual(["Tauri 2", "WebView2"]);
});
