export type ViewKey = "ditados" | "insights" | "ajustes";

export type SettingsTab = "geral" | "gravacao" | "transcricao" | "vocabulario";

export type InsightsTab = "uso" | "atividade" | "voz" | "palavras";

export type Navigate = (view: ViewKey, tab?: SettingsTab) => void;
