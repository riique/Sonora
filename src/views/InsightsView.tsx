import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { Button } from "../components/ui/Button";
import { ErrorState, Group, Pages, Row, Segmented } from "../components/ui/Surface";
import { formatUsd } from "../lib/applied";
import {
  getHistoryPage,
  getInsights,
  setInsightsBackfillPaused,
  type InsightPeriod,
  type InsightsResponse,
  type MetricTrend,
} from "../lib/tauri";
import type { InsightsTab } from "./index";
import { buildActivityCells, formatInsightNumber as number } from "./insights-utils";
import { VoiceInsights } from "./VoiceInsights";
import { WordInsights } from "./WordInsights";

const TABS: { key: InsightsTab; label: string }[] = [
  { key: "uso", label: "Uso" },
  { key: "atividade", label: "Atividade" },
  { key: "voz", label: "Sua voz" },
  { key: "palavras", label: "Palavras" },
];

const PERIODS: Array<{ value: InsightPeriod; label: string }> = [
  { value: "today", label: "Hoje" },
  { value: "last7_days", label: "7 dias" },
  { value: "last30_days", label: "30 dias" },
  { value: "all_time", label: "Tudo" },
];

const WEEKDAYS = ["segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado", "domingo"];

function duration(milliseconds: number) {
  const minutes = Math.round(milliseconds / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  return remaining ? `${hours} h ${remaining} min` : `${hours} h`;
}

function Stat({ value, label, note, title }: { value: string; label?: string; note: string; title?: string }) {
  return <div title={title}><p><strong>{value}</strong> {label}</p><p className="text-muted">{note}</p></div>;
}

function Share({ label, note, value }: { label: string; note?: string; value: number }) {
  return (
    <Row title={label} description={note}>
      <span className="meter" aria-hidden><span style={{ width: `${value}%` }} /></span>
      <span className="w-9 text-right">{number(value)}%</span>
    </Row>
  );
}

function UsagePage({ data, period, monthCost }: { data: InsightsResponse; period: ReactNode; monthCost: number | null }) {
  const speed = data.trends.find((trend) => trend.metric === "speaking_speed_wpm");
  const typical = data.usage.typical_wpm;
  return (
    <>
      <Group title="Seu uso" action={period} fixed>
        <div className="stats">
          <Stat value={number(data.usage.words)} label="palavras" note={`${number(data.usage.sessions)} ditados, ${duration(data.usage.audio_duration_ms)}`} />
          <Stat
            value={data.usage.average_wpm ? number(data.usage.average_wpm) : "—"}
            label="por minuto"
            note={speed?.change_percent != null ? `${number(Math.abs(speed.change_percent))}% ${speed.change_percent < 0 ? "abaixo" : "acima"} de antes` : typical ? `entre ${number(typical[0])} e ${number(typical[1])}` : "sem comparação"}
            title="Palavras divididas pelo tempo estimado de fala, sem contar o silêncio."
          />
          <Stat value={number(data.usage.manual_corrections)} label="correções" note={`${number(data.usage.vocabulary_corrections)} no vocabulário`} />
          {monthCost != null && <Stat value={formatUsd(monthCost)} note="custo neste mês" />}
        </div>
      </Group>
      <Group title="Onde você dita" rows={Math.max(1, data.application_details.length)}>
        {data.application_details.length ? data.application_details.map((item) => (
          <Share key={item.name} label={item.name} note={item.domains.map((domain) => domain.label).join(", ") || undefined} value={item.percentage} />
        )) : <p className="text-muted">O aplicativo de destino não foi identificado neste período.</p>}
      </Group>
      <Group title="O que você escreve" rows={Math.max(1, data.categories.length)}>
        {data.categories.length ? data.categories.map((item) => <Share key={item.label} label={item.label} value={item.percentage} />) : <p className="text-muted">Ainda não há dados suficientes.</p>}
      </Group>
    </>
  );
}

function ActivityCalendar({ activity }: { activity: InsightsResponse["temporal"]["activity"] }) {
  const cells = useMemo(() => buildActivityCells(activity), [activity]);
  const max = Math.max(1, ...cells.map((cell) => cell.count));
  const activeDays = cells.filter((cell) => cell.count > 0).length;
  const total = cells.reduce((sum, cell) => sum + cell.count, 0);
  return (
    <div className="days" role="img" aria-label={`${total} ditados em ${activeDays} dias ativos`}>
      {cells.map((cell) => {
        const strength = cell.count / max;
        return <span key={cell.key} data-level={cell.count === 0 ? 0 : strength > 0.66 ? 3 : strength > 0.33 ? 2 : 1} title={`${cell.key.split("-").reverse().join("/")}: ${cell.count} ${cell.count === 1 ? "ditado" : "ditados"}`} />;
      })}
    </div>
  );
}

const TREND_NAMES: Record<string, [string, string]> = {
  speaking_speed_wpm: ["Velocidade da fala", " por minuto"],
  voice_level_lufs: ["Volume da voz", " LUFS"],
  corrections_per_1000_words: ["Correções a cada mil palavras", ""],
  fillers_per_1000_words: ["Palavras de apoio a cada mil", ""],
};

function TrendRow({ trend }: { trend: MetricTrend }) {
  const [name, unit] = TREND_NAMES[trend.metric] ?? [trend.metric, ""];
  return <Row title={name}><span>{number(trend.previous, 1)} → {number(trend.current, 1)}{unit}</span></Row>;
}

function ActivityPage({ data, period }: { data: InsightsResponse; period: ReactNode }) {
  const { peak_hour: hour, peak_weekday: weekday, current_streak_days: streak, longest_streak_days: longest } = data.temporal;
  const clock = (value: number) => `${String(value % 24).padStart(2, "0")}:00`;
  return (
    <>
      <Group title="Últimos 91 dias" fixed><ActivityCalendar activity={data.temporal.activity} /></Group>
      <Group title="Quando você dita" action={period} rows={3}>
        <Row title="Horário mais ativo">{hour == null ? "Ainda aprendendo" : `${clock(hour)} às ${clock(hour + 1)}`}</Row>
        <Row title="Dia mais ativo">{weekday == null ? "Ainda aprendendo" : WEEKDAYS[weekday]}</Row>
        <Row title="Dias seguidos ditando">{streak}, recorde de {longest}</Row>
      </Group>
      <Group title="O que mudou" rows={Math.max(1, data.trends.length)}>
        {data.trends.length ? data.trends.map((trend) => <TrendRow key={trend.metric} trend={trend} />) : <p className="text-muted">Continue ditando para comparar com o período anterior.</p>}
      </Group>
    </>
  );
}

export function InsightsView({ tab: controlledTab, onTabChange }: { tab?: InsightsTab; onTabChange?: (tab: InsightsTab) => void } = {}) {
  const [localTab, setLocalTab] = useState<InsightsTab>("uso");
  const tab = controlledTab ?? localTab;
  const [monthCost, setMonthCost] = useState<number | null>(null);
  const [period, setPeriod] = useState<InsightPeriod>("last30_days");
  const [data, setData] = useState<InsightsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [backfillBusy, setBackfillBusy] = useState(false);
  const [backfillError, setBackfillError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const periodRef = useRef(period);
  const reloadRunningRef = useRef(false);
  const reloadQueuedRef = useRef(false);
  const reload = useCallback(async () => {
    if (reloadRunningRef.current) {
      reloadQueuedRef.current = true;
      return;
    }
    reloadRunningRef.current = true;
    try {
      do {
        reloadQueuedRef.current = false;
        const requestedPeriod = periodRef.current;
        if (mountedRef.current) setError(null);
        getHistoryPage("", 0, 1).then((page) => { if (mountedRef.current) setMonthCost(page.month_cost_usd ?? null); }).catch(() => {});
        try {
          const response = await getInsights(requestedPeriod);
          if (mountedRef.current && requestedPeriod === periodRef.current) setData(response);
        } catch (reason) {
          if (mountedRef.current) setError(String(reason));
        } finally {
          if (mountedRef.current) setLoading(false);
        }
      } while (reloadQueuedRef.current && mountedRef.current);
    } finally {
      reloadRunningRef.current = false;
    }
  }, []);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  useEffect(() => {
    periodRef.current = period;
    setLoading(true);
    void reload();
  }, [period, reload]);
  useEffect(() => {
    let disposed = false;
    const unlisten: Array<() => void> = [];
    void Promise.all([
      listen("insights-progress", () => void reload()),
      listen("insights-updated", () => void reload()),
    ]).then((listeners) => {
      if (disposed) listeners.forEach((listener) => listener());
      else unlisten.push(...listeners);
    });
    return () => { disposed = true; unlisten.forEach((listener) => listener()); };
  }, [reload]);
  const pauseBackfill = async () => {
    if (!data) return;
    setBackfillBusy(true); setBackfillError(null);
    try { await setInsightsBackfillPaused(!data.backfill.paused); await reload(); } catch (reason) { setBackfillError(String(reason)); } finally { setBackfillBusy(false); }
  };
  const periodControl = <Segmented<InsightPeriod> label="Período" value={period} onChange={setPeriod} options={PERIODS} />;
  const hasData = !!data?.usage.sessions;
  return (
    <Pages label="Páginas de Insights" pages={TABS} current={tab} onSelect={onTabChange ?? setLocalTab} note="Calculado neste computador.">
      {data?.backfill.running && (
        <div className="flex items-center justify-between gap-4" role="status">
          <p>{data.backfill.paused ? "Análise dos ditados antigos pausada" : "Analisando seus ditados antigos"} <span className="text-muted">{number(data.backfill.processed)} de {number(data.backfill.total)}</span></p>
          <Button disabled={backfillBusy} onClick={() => void pauseBackfill()}>{data.backfill.paused ? "Continuar" : "Pausar"}</Button>
        </div>
      )}
      {backfillError && <ErrorState>{backfillError}</ErrorState>}
      {error && <ErrorState>{error}</ErrorState>}
      {!data ? loading && <p className="text-muted">Carregando…</p> : !hasData ? (
        <Group title={period === "all_time" ? "Seus Insights começam com o próximo ditado" : "Nenhum ditado neste período"} action={periodControl} fixed>
          <p className="text-muted">O que você dita, onde e como aparece aqui conforme o uso.</p>
        </Group>
      ) : tab === "uso" ? <UsagePage data={data} period={periodControl} monthCost={monthCost} />
        : tab === "atividade" ? <ActivityPage data={data} period={periodControl} />
        : tab === "voz" ? <VoiceInsights data={data} reload={reload} />
        : <WordInsights data={data} reload={reload} period={periodControl} />}
    </Pages>
  );
}
