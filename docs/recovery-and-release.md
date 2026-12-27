# Dados, recuperação e distribuição

## Recuperação cotidiana

Diagnóstico e recuperação verifica presença do dispositivo, configuração da rota principal e integridade dos arquivos locais. Ele não grava áudio, valida chaves pela rede nem atesta permissões do microfone. A captura aceita até 15 minutos; ao chegar ao limite, o ditado é encerrado e transcrito. Um WAV incremental permite recuperar o áudio se o app, o microfone ou o disco falhar. Descartar uma gravação em andamento apaga o áudio dela. Retomar uma transcrição envia áudio aos provedores configurados, somente por ação do usuário.

Cancelar um ditado interrompe o trabalho local. Chamadas já recebidas pelo provedor podem ter sido processadas ou cobradas. Importação, exportação, arquivamento e geração do Voice Profile aguardam conclusão; a interface não oferece cancelamento dessas operações.

Excluir um ditado apaga de vez o texto e as cópias do áudio. O histórico (`history.events.jsonl`) é regravado sem ele logo depois; se o app fechar antes, a limpeza termina na próxima abertura. Um áudio que não puder ser apagado mantém o ditado no histórico, para tentar de novo.

Cada gravação fica em `audio/recovery` até o ditado entrar no histórico com o áudio salvo; então a cópia é removida. Quando ela é o único áudio de um ditado, continua guardada e é usada para ouvir e retranscrever. **Ditados › Mais › Liberar espaço** remove cópias repetidas, gravações descartadas e sobras de versões antigas, sempre depois de mostrar a lista.

Depois da primeira regravação, o histórico não abre em versões anteriores a esta. Guarde uma cópia do AppData antes de voltar de versão.

## Benchmark offline

`npm run benchmark -- docs/benchmark-fixture.jsonl <novo-arquivo-de-resultados.json>` valida o harness com texto sintético. Não chama APIs. Para avaliar modelos, forneça referências revisadas e transcrições obtidas com autorização independente, separadas por `pipeline`.

Cada linha contém `reference`, `hypothesis`, termos literais opcionais e, quando medidos, `latency_ms`, `audio_seconds` e `cost_usd`. WER/CER normalizam NFC, caixa e pontuação; a preservação de termos compara a grafia literal, adequada a nomes e código. Segmente textos com mais de 10 mil caracteres. Ausência de custo/duração produz `null`, nunca custo zero estimado. O fixture não demonstra qualidade relativa dos modos ou provedores. Use amostras de português, code-switching, nomes, código, silêncio e ruído com consentimento.

## Qualificação e distribuição

Ambiente qualificado: Windows x64, Node 24 e Rust 1.97.1. `npm run lint` executa TypeScript estrito e contratos de versões, CSP e capabilities. A CI também roda testes, clippy sem warnings, scanners e Tauri build. O workflow usa ações fixadas por commit. Um push na `main` publica a versão assinada somente se todas as checagens passarem.

Os installers e `SHA256SUMS.txt` permitem conferir integridade. Um checksum sozinho não atesta a identidade do editor. Authenticode requer certificado de distribuição do proprietário, ausente nesta conta na qualificação de 2026-09-04. Não foi criada assinatura fictícia. Para distribuição pública, assine EXE/MSI/NSIS pelo processo de custódia do certificado e verifique a cadeia e o timestamp antes de publicar.

Upgrade local: preserve o instalador anterior e um backup completo do AppData, encerre o processo, execute NSIS `/S`, confira exit code, versão do executável e registro, e reabra. Rollback para 1.0.33 exige também restaurar o checkpoint anterior do AppData: essa versão não entende o journal incremental nem as credenciais DPAPI. Preserve uma cópia dos dados novos antes de retornar. Não reinstale a versão anterior sobre dados novos esperando compatibilidade.

Os testes automatizados não substituem validação física de microfone/hotplug/mute, atalhos, UI Automation, clipboard, múltiplos monitores, extensão carregada no navegador, APIs reais e estabilidade prolongada. Não foi usado computer use nesta implementação. A extensão deve ser recarregada pelo usuário para aplicar o protocolo novo.
