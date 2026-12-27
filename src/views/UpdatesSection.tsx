import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { Button } from "../components/ui/Button";
import { Row } from "../components/ui/Surface";
import { Toggle } from "../components/ui/Toggle";
import { checkForUpdate, installUpdate, onUpdateReady, type UpdateInfo } from "../lib/tauri";
import { useFeatures } from "../lib/useFeatures";

/** Automatic updates from GitHub Releases: two rows of Ajustes › Geral. */
export function UpdateRows() {
  const { features, update, error: featuresError } = useFeatures();
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [state, setState] = useState<"idle" | "checking" | "installing">("idle");
  const [message, setMessage] = useState("");
  const [version, setVersion] = useState("");

  useEffect(() => {
    getVersion().then((value) => setVersion(value ?? "")).catch(() => {});
  }, []);

  useEffect(() => {
    const subscription = onUpdateReady(setInfo);
    return () => {
      subscription.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);

  const check = async () => {
    setState("checking");
    setMessage("");
    try {
      const next = await checkForUpdate();
      setInfo(next);
      setMessage(next.available ? "" : "Você está na versão mais recente.");
    } catch (checkError) {
      setMessage(`Não foi possível verificar agora: ${String(checkError)}`);
    } finally {
      setState("idle");
    }
  };

  const install = async () => {
    setState("installing");
    setMessage("");
    try {
      await installUpdate();
    } catch (installError) {
      setMessage(String(installError));
      setState("idle");
    }
  };

  const installed = info?.current_version || version;
  return (
    <>
      <Row title="Atualizar automaticamente" description={featuresError || "Instala ao abrir o Sonora, nunca durante um ditado."}>
        <Toggle label="Atualizar automaticamente" checked={features?.auto_update ?? true} disabled={!features} onChange={(value) => void update({ auto_update: value })} />
      </Row>
      <Row
        title={info?.available ? `Versão ${info.available} disponível` : installed ? `Versão ${installed}` : "Versão"}
        description={message || (info?.available ? "Reinicie para instalar. Leva poucos segundos." : undefined)}
      >
        {info?.available ? (
          <Button variant="primary" disabled={state !== "idle"} onClick={() => void install()}>{state === "installing" ? "Reiniciando…" : "Reiniciar e atualizar"}</Button>
        ) : (
          <Button disabled={state !== "idle"} onClick={() => void check()}>{state === "checking" ? "Verificando…" : "Verificar atualização"}</Button>
        )}
      </Row>
    </>
  );
}
