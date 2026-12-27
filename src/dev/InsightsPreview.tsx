import { useState } from "react";
import { insightsFixture } from "../../tests/fixtures/insights";
import { Button } from "../components/ui/Button";
import { Pages } from "../components/ui/Surface";
import { VoiceInsights } from "../views/VoiceInsights";
import { WordInsights } from "../views/WordInsights";

/** Only dynamically imported in development. No user data or provider calls. */
export function InsightsPreview() {
  const [empty, setEmpty] = useState(false);
  const [page, setPage] = useState<"voz" | "palavras">("voz");
  const data = insightsFixture(!empty);
  if (empty) { data.voice_evidence.signature_candidates = {}; data.voice_evidence.recurring_topics = []; }
  const reload = async () => {};
  return (
    <main className="grid h-screen">
      <Pages label="Prévia com dados fictícios" pages={[{ key: "voz", label: "Sua voz" }, { key: "palavras", label: "Palavras" }]} current={page} onSelect={setPage}>
        <Button className="self-start" onClick={() => setEmpty(!empty)}>{empty ? "Ver retrato" : "Ver estado inicial"}</Button>
        {page === "voz" ? <VoiceInsights data={data} reload={reload} /> : <WordInsights data={data} reload={reload} />}
      </Pages>
    </main>
  );
}
