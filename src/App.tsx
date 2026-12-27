import { useState } from "react";
import { ShortcutWarning, TopBar } from "./components/TopBar";
import { Notices } from "./components/Notices";
import { useOnAir } from "./recording/useOnAir";
import type { InsightsTab, Navigate, SettingsTab, ViewKey } from "./views";
import { ConfiguracoesView } from "./views/ConfiguracoesView";
import { DitadosView } from "./views/DitadosView";
import { InsightsView } from "./views/InsightsView";

export default function App() {
  const [view, setView] = useState<ViewKey>("ditados");
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("geral");
  const [insightsTab, setInsightsTab] = useState<InsightsTab>("uso");
  const onAir = useOnAir();

  const navigate: Navigate = (next, tab) => {
    if (tab) setSettingsTab(tab);
    setView(next);
  };

  return (
    <div className="app">
      <a href="#main-content" className="skip-link">Pular para o conteúdo</a>
      <TopBar current={view} onSelect={(next) => navigate(next)} onAir={onAir} />
      <div><ShortcutWarning onFix={() => navigate("ajustes", "gravacao")} /></div>
      <main id="main-content" tabIndex={-1} className="grid min-h-0 outline-none">
        {view === "ditados" && <DitadosView />}
        {view === "insights" && <InsightsView tab={insightsTab} onTabChange={setInsightsTab} />}
        {view === "ajustes" && <ConfiguracoesView tab={settingsTab} onTabChange={setSettingsTab} />}
      </main>
      <Notices />
    </div>
  );
}
