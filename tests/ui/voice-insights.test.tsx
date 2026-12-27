import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { insightsFixture } from "../fixtures/insights";
const bridge = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke }));
import { VoiceInsights } from "../../src/views/VoiceInsights";
import { WordInsights } from "../../src/views/WordInsights";
let host: HTMLDivElement;
let root: Root;
const reload = vi.fn(async () => {});
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  bridge.invoke.mockReset(); reload.mockClear();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const action = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label)!;
const progress = () => host.querySelector("#voice-profile-progress")?.textContent;

test("portrait is readable without exposing confidence, models or acoustic numbers upfront", async () => {
  await act(async () => root.render(<VoiceInsights data={insightsFixture()} reload={reload} />));
  expect(host.querySelector(".group strong")?.textContent).toBe("Ideias que ganham forma.");
  for (const habit of ["Pensa em voz alta", "Traz exemplos", "Vai direto ao ponto"]) expect(host.textContent).toContain(habit);
  const measures = host.querySelector<HTMLDetailsElement>("details")!;
  expect(measures.open).toBe(false);
  expect(measures.textContent).toContain("LUFS");
  expect(host.textContent!.replace(measures.textContent!, "")).not.toMatch(/LUFS|confiança|OpenRouter|MATTR/);
  expect(bridge.invoke).not.toHaveBeenCalled();
});

test("AI generation waits for explicit confirmation and survives failure", async () => {
  const data = insightsFixture(); data.profile_generation_ready = true;
  bridge.invoke.mockRejectedValue(new Error("synthetic provider failure"));
  await act(async () => root.render(<VoiceInsights data={data} reload={reload} />));
  await act(async () => action("Atualizar").click());
  expect(host.querySelector<HTMLDialogElement>("dialog")?.open).toBe(true);
  expect(host.querySelector("dialog")?.textContent).toContain("meta/muse-spark-1.3-contributor");
  expect(bridge.invoke).not.toHaveBeenCalled();
  await act(async () => action("Criar retrato").click());
  expect(bridge.invoke).toHaveBeenCalledWith("generate_ai_voice_profile");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Não foi possível criar seu retrato");
  expect(host.textContent).toContain("Ideias que ganham forma");
  expect(action("Atualizar").disabled).toBe(false);
});

test("update stays visible with words remaining and enables only at the backend milestone", async () => {
  const data = insightsFixture();
  await act(async () => root.render(<VoiceInsights data={data} reload={reload} />));
  const button = action("Atualizar");
  expect(button.disabled).toBe(true);
  expect(button.getAttribute("aria-describedby")).toBe("voice-profile-progress");
  expect(progress()).toBe("Faltam 760 palavras ditadas.");
  await act(async () => button.click());
  expect(host.querySelector("dialog")).toBeNull();

  data.profile_progress_words = 1999;
  await act(async () => root.render(<VoiceInsights data={{...data}} reload={reload} />));
  expect(progress()).toBe("Falta 1 palavra ditada.");
  expect(button.disabled).toBe(true);

  data.profile_progress_words = 2000; data.profile_generation_ready = true;
  await act(async () => root.render(<VoiceInsights data={{...data}} reload={reload} />));
  expect(button.disabled).toBe(false);
  expect(progress()).toBe("Você já pode criar um novo.");
  expect(bridge.invoke).not.toHaveBeenCalled();
});

test("first portrait shows its own remaining words without claiming automatic generation", async () => {
  const data = insightsFixture(false); data.profile_progress_words = 120; data.profile_required_words = 500;
  await act(async () => root.render(<VoiceInsights data={data} reload={reload} />));
  expect(host.textContent).toContain("Criar retrato");
  expect(action("Criar").disabled).toBe(true);
  expect(progress()).toBe("Faltam 380 palavras ditadas.");
  expect(bridge.invoke).not.toHaveBeenCalled();
});

test("empty profile and disabled AI retain local discoveries and optional preferences", async () => {
  const data = insightsFixture(false); data.profile_enabled = false;
  await act(async () => root.render(<><VoiceInsights data={data} reload={reload} /><WordInsights data={data} reload={reload} /></>));
  expect(host.textContent).toContain("Seu jeito de falar vai aparecer aqui");
  expect(host.textContent).toContain("Vamos por partes");
  expect(progress()).toBeUndefined();
  expect(host.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("false");
  expect(bridge.invoke).not.toHaveBeenCalled();
});

test("vocabulary stays one click away and reports failures", async () => {
  bridge.invoke.mockResolvedValueOnce(undefined);
  await act(async () => root.render(<WordInsights data={insightsFixture()} reload={reload} />));
  await act(async () => action("Adicionar ao vocabulário").click());
  expect(bridge.invoke).toHaveBeenCalledWith("add_insight_correction_to_vocabulary", { before: "planejar", after: "planejamento" });
  expect(reload).toHaveBeenCalledOnce();
  bridge.invoke.mockRejectedValueOnce(new Error("synthetic"));
  await act(async () => action("Adicionar ao vocabulário").click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Não foi possível adicionar");
});
