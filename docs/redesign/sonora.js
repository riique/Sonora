// Protótipo navegável. Dados inventados; nada aqui fala com o app real.
// ?tela=…&tema=claro|escuro&estado=pronto|gravando|transcrevendo abre direto numa tela.
const q = new URLSearchParams(location.search);
const S = { tela: q.get("tela") || "ditados", tema: q.get("tema") || (matchMedia("(prefers-color-scheme: dark)").matches ? "escuro" : "claro"), estado: q.get("estado") || "pronto", sel: 0, menu: false, busca: "", op: { prov: 0, tema: 0, modo: 0, mic: 1, periodo: 2 }, on: { inicio: true, admin: false, barra: false, auto: true, retrato: true, teste: false }, chave: q.get("chave") || "", salvo: false, termo: "", voc: ["AssemblyAI", "Figma", "Kanban", "Marina Prado", "OpenRouter", "PostgreSQL", "provider-routing.json", "Scribe v3", "Supabase", "Tailwind", "Vite", "WebView2", "WhatsApp"] };
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
if (S.tela === "detalhes") S.menu = true;
if (S.tela === "falha") S.sel = 2;
if (q.has("fonte")) document.documentElement.dataset.fonte = q.get("fonte");

const ic = (d) => `<svg viewBox="0 0 16 16" aria-hidden="true">${d}</svg>`;
const I = { baixo: ic('<path d="M4 6l4 4 4-4"/>'), x: ic('<path d="M4 4l8 8M12 4l-8 8"/>'), min: ic('<path d="M3 8h10"/>'), max: ic('<rect x="3.5" y="3.5" width="9" height="9"/>'), ok: ic('<path d="M3.5 8.5l3 3 6-7"/>'), toca: ic('<path d="M5 3.5v9l7-4.5z"/>') };
const teclas = (...k) => `<span class="teclas" aria-label="${k.join(" mais ")}">${k.map((t) => `<kbd>${t}</kbd>`).join("")}</span>`;
const bt = (t, c = "", a = "") => `<button class="bt ${c}" ${a}>${t}</button>`;
const seg = (id, ops) => `<div class="seg" role="group">${ops.map((o, i) => `<button data-op="${id}:${i}" aria-pressed="${S.op[id] === i}">${o}</button>`).join("")}</div>`;
const liga = (id, nome) => `<button class="liga" role="switch" aria-label="${nome}" data-on="${id}" aria-checked="${S.on[id]}"><i></i></button>`;
const escolhe = (v) => `<button class="campo lista-op">${v}${I.baixo}</button>`;
const linha = (t, d, c = "") => `<div class="linha"><div>${t}${d ? `<p>${d}</p>` : ""}</div>${c}</div>`;
const fato = (t, v, n) => linha(t, n, `<div class="v">${v}</div>`);
// n = quantas linhas o grupo tem: a altura livre da coluna é dividida por elas
const grupo = (t, n, h, extra = "") => `<section class="grupo" style="--n:${n}"><h2>${t}${extra}</h2>${h}</section>`;

const F = [
  ["Hoje", "14:32", "0:21", "Revisei a proposta e acho que dá para simplificar. Em vez de três etapas, a pessoa escolhe o plano, informa o e-mail e já entra. O resto a gente pergunta depois, quando fizer sentido. Se todo mundo concordar, eu ajusto o protótipo hoje e mando amanhã cedo."],
  ["Hoje", "14:05", "0:08", "Oi, Marina. Consegui liberar a agenda de quinta à tarde. Podemos fazer às quinze horas?"],
  ["Hoje", "11:48", "0:34", null],
  ["Hoje", "10:20", "0:06", "Lista do mercado: café, pão, tomate, azeite e papel-toalha."],
  ["Hoje", "09:12", "0:09", "Abrir uma tarefa para revisar os textos da tela de pagamento antes da próxima versão."],
  ["Ontem", "18:40", "0:11", "O relatório ficou bom. Só troca o gráfico da segunda página por uma tabela, fica mais fácil de comparar."],
  ["Ontem", "16:22", "0:05", "Lembrar de renovar o domínio até o fim do mês."],
  ["Ontem", "15:03", "0:07", "Pode aprovar o orçamento. O prazo de dez dias funciona para a gente."],
  ["Ontem", "11:31", "0:15", "Resumo da reunião: o lançamento fica para fevereiro, o suporte começa a ser treinado em janeiro e a página nova entra no ar uma semana antes."],
  ["Ontem", "09:47", "0:06", "Bom dia! Já estou vendo isso e te respondo até o almoço."],
  ["Ontem", "09:15", "0:12", "Ideia para o fim de semana: separar as fotos da viagem, escolher umas vinte e mandar imprimir. O álbum pode ser presente de aniversário."],
  ["Ontem", "08:50", "0:04", "Avisar que chego dez minutos atrasado."],
];

const INS = [["uso", "Uso"], ["atividade", "Atividade"], ["voz", "Sua voz"], ["palavras", "Palavras"]];
const AJU = [["geral", "Geral"], ["gravacao", "Gravação"], ["transcricao", "Transcrição"], ["vocabulario", "Vocabulário"]];

function topo() {
  const aba = [INS, AJU].find((g) => g.some(([k]) => k === S.tela))?.[0][0] || "ditados";
  const e = { pronto: `<span>Pronto</span>${teclas("Ctrl", "B")}`, gravando: `<span class="ponto"></span><span class="red">Gravando 0:12</span><span class="dica">${teclas("Ctrl", "B")} encerra</span>`, transcrevendo: `<span>Transcrevendo…</span><span class="dica">${teclas("Ctrl", "Q")} cancela</span>` }[S.estado];
  return `<header class="topo"><span class="marca">Sonora</span><nav class="abas" aria-label="Principal">${[["ditados", "Ditados"], ["uso", "Insights"], ["geral", "Ajustes"]].map(([k, t]) => `<button data-ir="${k}" ${k === aba ? 'aria-current="page"' : ""}>${t}</button>`).join("")}</nav>
  <div class="estado" role="status">${e}</div><div class="janela"><button aria-label="Minimizar">${I.min}</button><button aria-label="Maximizar">${I.max}</button><button aria-label="Fechar">${I.x}</button></div></header>`;
}

function ditados() {
  if (S.tela === "vazio") return `<main class="ditados"><section class="lista"><div class="busca"><input class="campo" type="search" aria-label="Buscar ditados" placeholder="Buscar" disabled></div><div class="rolagem"><p class="muted" style="padding:4px 12px">Seus ditados aparecem aqui.</p></div></section>
    <section class="leitura"><div class="cabeca"><h2>Falta uma chave para começar</h2></div><div class="corpo inicio"><section><h1>1. Cole sua chave de API</h1><p class="muted">O Sonora usa o seu provedor de transcrição. A chave fica neste computador.</p><div class="fila">${seg("prov", ["OpenRouter", "ElevenLabs", "AssemblyAI"])}</div><div class="fila" style="flex-wrap:nowrap"><input class="campo" aria-label="Chave de API" placeholder="Chave do ${["OpenRouter", "ElevenLabs", "AssemblyAI"][S.op.prov]}">${bt("Salvar", "p", 'data-ir="ditados"')}</div></section>
    <section><h1>2. Dite em qualquer aplicativo</h1><p class="muted">Aperte, fale e aperte de novo. O texto aparece onde está o cursor.</p><div class="fila">${teclas("Ctrl", "B")}</div></section></div></section></main>`;
  let dia = "";
  const vis = F.map((f, i) => [f, i]).filter(([f]) => !S.busca || (f[3] || "").toLowerCase().includes(S.busca.toLowerCase()));
  const itens = vis.map(([f, i]) => { const h = f[0] !== dia ? `<h2>${(dia = f[0])}</h2>` : ""; return `${h}<button class="fala" data-sel="${i}" ${i === S.sel && S.tela !== "arquivo" ? "aria-current=true" : ""}><span class="muted">${f[1]}</span><span ${f[3] ? "" : 'class="red"'}>${f[3] || "Falha na transcrição"}</span></button>`; }).join("");
  const lista = `<section class="lista"><div class="busca"><input class="campo" id="busca" type="search" aria-label="Buscar ditados" placeholder="Buscar" value="${esc(S.busca)}"></div><div class="rolagem">${itens || '<p class="muted" style="padding:12px">Nada encontrado. Tente outro trecho da fala.</p>'}</div><footer class="rodape">${bt("Transcrever arquivo", "g", 'data-ir="arquivo"')}${bt("Mais", "g")}</footer></section>`;
  return `<main class="ditados">${lista}<section class="leitura">${leitura()}</section></main>`;
}

function leitura() {
  const f = F[S.sel];
  if (S.tela === "arquivo") return `<div class="cabeca"><h2>Transcrever arquivo</h2><div class="acoes">${bt("Fechar", "", 'data-ir="ditados"')}</div></div><div class="corpo cheio"><button class="solta"><span class="t3">Arraste um áudio ou clique para escolher</span><br><span class="muted">WAV, MP3, M4A, FLAC, OGG, AAC, WEBM ou MP4<br>O resultado entra na lista de ditados e não é colado em lugar nenhum.</span></button></div>`;
  const meta = `<span class="muted meta">${f[0]}, ${f[1]}${f[3] ? ` · ${f[3].split(/\s+/).length} palavras` : ""}</span>`;
  if (!f[3]) return `<div class="cabeca">${meta}<div class="acoes">${bt("Tentar de novo", "p")}${bt("Mais", "", "data-menu")}${menu(true)}</div></div><div class="corpo"><h1 class="red">Falha na transcrição</h1><p style="margin-top:8px">A ElevenLabs não respondeu e a reserva também falhou. O áudio está guardado: dá para tentar de novo sem repetir a fala.</p></div>${pe(f)}`;
  if (S.tela === "editar") return `<div class="cabeca">${meta}<div class="acoes">${bt("Cancelar", "", 'data-ir="ditados"')}${bt("Salvar", "p", 'data-ir="ditados"')}</div></div><div class="corpo cheio"><textarea class="texto" aria-label="Editar texto">${f[3]}</textarea></div>${pe(f)}`;
  return `<div class="cabeca">${meta}<div class="acoes">${bt("Copiar", "p", "data-copiar")}${bt("Editar", "", 'data-ir="editar"')}${bt("Mais", "", `data-menu aria-expanded="${S.menu}"`)}${menu()}</div></div><div class="corpo"><p class="texto">${f[3]}</p></div>${pe(f)}`;
}
const menu = (falha) => !S.menu ? "" : `<div class="menu" role="menu">${(falha ? ["Mostrar áudio na pasta"] : ["Transcrever de novo", "Avaliar pronúncia", "Voltar à versão bruta", "Mostrar áudio na pasta"]).map((t) => `<button role="menuitem">${t}</button>`).join("")}<hr><button role="menuitem" class="red">Excluir</button></div>`;
// Pé da leitura: o áudio e os dados do ditado, sempre à vista
const pe = (f) => { const alt = Array.from({ length: 72 }, (_, i) => Math.round(3 + 25 * Math.abs(Math.sin(i * .9 + S.sel) * Math.sin(i * .23 + 1) * Math.cos(i * .071 + S.sel))));
  const dados = f[3] ? "ElevenLabs Scribe v3 pelo OpenRouter · 1,2 s · US$ 0,0021" : "ElevenLabs Scribe v3, depois Whisper · 2 tentativas";
  return `<footer class="pe"><div class="som"><button class="bt toca" aria-label="Ouvir">${I.toca}</button><div class="faixa-som" aria-hidden="true">${alt.map((h) => `<i style="height:${h}px"></i>`).join("")}</div><span class="muted">${f[2]}</span></div><p class="muted">${dados}</p></footer>`; };

const pct = (t, n, d) => linha(t, d, `<div class="medida"><div class="barra"><i style="width:${n}%"></i></div><span>${n}%</span></div>`);
const num = (v, t, d, x = "") => `<div><div><b class="t3">${v}</b> ${t}<p class="muted">${d}</p></div>${x}</div>`;

const periodo = () => seg("periodo", ["Hoje", "7 dias", "30 dias", "Tudo"]);
const PAG = {
  uso: () => `<section class="grupo fixo"><h2>Seu uso${periodo()}</h2><div class="numeros">${num("12.480", "palavras", "214 ditados")}${num("129", "por minuto", "4% acima do anterior")}${num("12", "correções", "5 já no vocabulário")}${num("US$ 0,42", "", "1 h 37 min de áudio")}</div></section>
    ${grupo("Onde você dita", 4, pct("Google Chrome", 46) + pct("Visual Studio Code", 27) + pct("Slack", 18) + pct("Word", 9))}
    ${grupo("O que você escreve", 3, pct("Mensagens", 41) + pct("Documentos", 33) + pct("Código", 26))}`,
  atividade: () => { const n = "0010213002101320012023100210132010213201002312101320210013201021320100231210132021001320102132"; return `<section class="grupo fixo"><h2>Últimos 91 dias</h2><div class="dias" role="img" aria-label="Atividade diária nos últimos 91 dias">${[...n.slice(0, 91)].map((c) => `<i class="n${c}"></i>`).join("")}</div></section>
    ${grupo("Quando você dita", 3, fato("Horário mais ativo", "14:00 às 15:00") + fato("Dia mais ativo", "terça-feira") + fato("Dias seguidos ditando", "3, recorde de 6"))}
    ${grupo("Som do microfone", 2, fato("Volume e nível médio", "−31 LUFS, −30 dBFS") + fato("Picos e ruído", "−12 dBFS, 22 dB"))}`; },
  voz: () => `<section class="grupo fixo"><h2>Seu retrato</h2><p class="retrato"><b>Ideias que ganham forma.</b> Você usa a fala para organizar o que está pensando. Costuma começar com uma ideia e dar forma a ela com exemplos, como quem conversa para chegar a uma conclusão.</p></section>
    ${grupo("Seus hábitos", 3, linha("Pensa em voz alta", "Desenvolve a ideia enquanto fala, um passo de cada vez.") + linha("Traz exemplos", "Explica o que quer dizer com situações do dia a dia.") + linha("Vai direto ao ponto", "Começa pelo que precisa resolver."))}
    ${grupo("Retrato com IA", 2, linha("Escrever com IA", "Envia só estatísticas e termos filtrados. Você confirma a cada vez.", liga("retrato", "Retrato com IA")) + linha("Atualizar retrato", "Faltam 760 palavras ditadas.", bt("Atualizar", "", "disabled")))}`,
  palavras: () => `${grupo("Suas palavras", 6, fato("Expressão que é sua", "“Vamos por partes”") + fato("Palavra frequente", "ideia") + fato("Como costuma começar", "“Acho que”") + fato("Para ligar ideias", "“por exemplo”") + fato("Assuntos que voltam", "Projetos e ideias, planos do dia, conversas") + fato("Variedade de palavras", "Alta"), periodo())}
    ${grupo("Para melhorar", 2, linha("Dê um título à ideia", "Diga em uma frase o que quer guardar.") + linha('<span class="muted">planejar</span> → planejamento', "Correção que se repete.", bt("Adicionar ao vocabulário")))}`,
  geral: () => grupo("Geral", 6, linha("Tema", "", seg("tema", ["Sistema", "Claro", "Escuro"])) + linha("Iniciar com o Windows", "Abre em segundo plano, na bandeja.", liga("inicio", "Iniciar com o Windows")) + linha("Executar como administrador", "Para colar em aplicativos abertos como administrador.", liga("admin", "Executar como administrador")) + linha("Barra de ditado sempre visível", "Desligada, ela aparece só enquanto você dita.", liga("barra", "Barra de ditado sempre visível")) + linha("Atualizar automaticamente", "Instala ao abrir o Sonora, nunca durante um ditado.", liga("auto", "Atualizar automaticamente")) + linha("Versão 2.7.0", "", bt("Verificar atualização"))),
  gravacao: () => `${grupo("Atalhos", 4, linha("Modo de gravação", S.op.modo ? "Segure enquanto fala." : "Aperte para começar e de novo para terminar.", seg("modo", ["Apertar", "Segurar"])) + linha("Ditar", "Cola o texto onde está o cursor.", `<div class="fila">${teclas("Ctrl", "B")}${bt("Alterar")}</div>`) + linha("Comando de voz", "Diga o que fazer com o texto selecionado.", `<div class="fila">${bt("Desativar", "g m")}${teclas("Ctrl", "Shift", "B")}${bt("Alterar")}</div>`) + linha("Cancelar", "Descarta a gravação sem colar nada.", `<div class="fila">${teclas("Ctrl", "Q")}${bt("Alterar")}</div>`))}
    ${grupo("Microfone", 3, linha("Dispositivo", "Se sumir, usa o padrão do Windows.", escolhe("Padrão do Windows")) + linha("Manter pronto", ["Só abre ao gravar. Pode cortar o início.", "Fica aberto 10 minutos depois do ditado.", "Fica aberto o tempo todo."][S.op.mic], seg("mic", ["Desligado", "Após uso", "Sempre"])) + linha("Testar", "Fale algo e veja o nível.", `<div class="fila">${S.on.teste ? '<div class="barra"><i style="width:62%"></i></div>' : ""}${bt(S.on.teste ? "Parar" : "Testar", "", 'data-on="teste"')}</div>`))}`,
  transcricao: () => `${grupo("Transcrição", 2, linha("Provedor", "Quem transforma sua fala em texto.", escolhe("OpenRouter")) + linha("Modelo", "Se falhar, o Whisper assume.", escolhe("ElevenLabs Scribe v3")), S.salvo ? '<span class="green">Salvo</span>' : "")}
    ${grupo("Chaves de API", 3, chaves()).replace('class="grupo"', S.chave ? 'class="grupo fixo"' : 'class="grupo"')}
    <p class="muted">As chaves ficam neste computador, protegidas pela sua conta do Windows.</p>`,
  vocabulario: () => `<section class="grupo fixo"><h2>Vocabulário<span class="muted">${S.voc.length} termos</span></h2><p class="muted">Nomes e termos que o Sonora deve escrever exatamente assim.</p><div class="novo"><input class="campo" id="termo" placeholder="Buscar ou adicionar termo" aria-label="Buscar ou adicionar termo" value="${esc(S.termo)}">${bt("Adicionar", "p", "data-novo")}</div>
    ${S.voc.includes("Tauri") ? "" : `<div class="linha sugestao"><div><span class="muted">tauri</span> → <b>Tauri</b><p>Você corrigiu 3 vezes.</p></div><div class="fila">${bt("Ignorar", "g")}${bt("Adicionar", "", 'data-sugere="Tauri"')}</div></div>`}</section><div class="termos">${termos()}</div>`,
};
const pagina = (g) => `<main class="dupla"><nav class="lado" aria-label="Seções">${g.map(([k, t]) => `<button data-ir="${k}" ${k === S.tela ? 'aria-current="page"' : ""}>${t}</button>`).join("")}</nav><div class="pagina" data-pag="${S.tela}">${PAG[S.tela]()}</div></main>`;

const PROV = [["AssemblyAI", 0], ["ElevenLabs", 1], ["OpenRouter", 2]];
const chaves = () => PROV.map(([p, n]) => { const ab = S.chave === p; return linha(p, "", `<div class="fila"><span class="muted">${n ? n + (n > 1 ? " chaves" : " chave") : "Sem chave"}</span>${bt(ab ? "Fechar" : n ? "Gerenciar" : "Adicionar", "", `data-chave="${ab ? "" : p}" aria-expanded="${ab}"`)}</div>`).replace('"linha"', ab ? '"linha aberta"' : '"linha"') + (ab ? `<div class="chaves">${Array.from({ length: n || 1 }, (_, i) => `<div><input class="campo" aria-label="Chave ${i + 1}" placeholder="${n ? "Protegida. Digite para substituir." : "Cole a chave aqui"}">${n ? bt("Remover", "r") : ""}</div>`).join("")}<div style="justify-content:space-between;align-items:center">${bt("Outra chave")}${bt("Salvar", "p", "data-salvar")}</div></div>` : ""); }).join("");
const termos = () => { const t = S.termo.trim().toLowerCase(), v = S.voc.map((x, i) => [x, i]).filter(([x]) => x.toLowerCase().includes(t)); return v.length ? v.map(([x, i]) => `<div class="linha termo"><button data-termo="${i}" title="Clique para corrigir">${esc(x)}</button>${bt("Remover", "g m", `data-tira="${i}" aria-label="Remover ${esc(x)}"`)}</div>`).join("") : `<p class="muted" style="padding:12px 0">Nenhum termo parecido. Adicione este.</p>`; };

const onda = (h) => `<span class="onda">${h.map((n) => `<i style="height:${n}px"></i>`).join("")}</span>`;
const W = [4, 7, 12, 8, 15, 18, 11, 16, 9, 13, 6, 10, 5, 8, 4], xb = `<button aria-label="Cancelar">${I.x}</button>`;
const PIL = [
  ["Parada", `<span class="pilula">${onda([4, 8, 12, 8, 4])}</span>`],
  ["Mouse em cima", `<span class="pilula">${onda([4, 8, 12, 8, 4])}<span>Ditar</span><span class="cinza">Ctrl B</span></span>`],
  ["Gravando", `<span class="pilula x y">${xb}${onda(W)}<span>0:12</span><button class="para" aria-label="Encerrar"><i></i></button></span>`],
  ["Transcrevendo", `<span class="pilula x"><span>Transcrevendo…</span>${xb}</span>`],
  ["Usando a reserva", `<span class="pilula x"><span>Usando a reserva…</span>${xb}</span>`],
  ["Pronto", `<span class="pilula so">${I.ok}</span>`],
  ["Sem voz", `<span class="pilula">Nenhuma voz encontrada</span>`],
  ["Falha", `<span class="pilula x"><span>Falha na transcrição</span><button class="tx">Tentar de novo</button>${xb}</span>`],
];
const barra = () => `<main class="solto"><h1>Barra de ditado</h1><p class="muted">Uma altura só, sempre preta, sobre qualquer aplicativo.</p><div class="palco">${["claro", "escuro"].map((c) => `<div class="${c}">${PIL.map(([t, h]) => `<div class="e"><span>${t}</span><div>${h}</div></div>`).join("")}</div>`).join("")}</div></main>`;
const pecas = () => `<main class="solto"><h1>Peças</h1><div class="pecas">
  <section><h2>Cores</h2><div class="fila">${[["Fundo", "bg"], ["Apoio", "fill"], ["Linha", "line"], ["Borda", "line-strong"], ["Cinza", "muted"], ["Texto", "ink"], ["Alerta", "red"], ["Certo", "green"]].map(([t, v]) => `<div class="cor"><i style="background:var(--${v})"></i>${t}</div>`).join("")}</div></section>
  <section><h2>Texto</h2><p class="t3">20 para números e avisos grandes</p><p style="font-size:15px;margin:8px 0">15 para ler, para a marca e para os grupos</p><p>13 para todo o resto. Só regular e semibold.</p></section>
  <section><h2>Botões</h2><div class="fila">${bt("Copiar", "p")}${bt("Editar")}${bt("Mais", "g")}${bt("Remover", "r")}${bt("Indisponível", "", "disabled")}</div></section>
  <section><h2>Controles</h2><div class="fila"><input class="campo" style="width:200px" placeholder="Buscar">${escolhe("Padrão do Windows")}</div><div class="fila">${seg("tema", ["Sistema", "Claro", "Escuro"])}${liga("inicio", "Ligado")}${liga("admin", "Desligado")}${teclas("Ctrl", "B")}</div></section>
  <section><h2>Avisos</h2><div class="aviso"><h3>Sonora 2.8.0 está pronta</h3><p class="muted">Reinicie agora ou deixe para a próxima vez que abrir.</p><div class="acoes">${bt("Reiniciar", "p")}${bt("Depois", "g")}</div></div><div class="aviso" style="margin-top:12px"><h3>Adicionar “Tauri” ao vocabulário?</h3><p class="muted">Você corrigiu “tauri” 3 vezes.</p><div class="acoes">${bt("Adicionar", "p")}${bt("Não sugerir", "g")}</div></div></section>
  <section><h2>Confirmação</h2><div class="dialogo"><h1>Criar seu retrato com IA?</h1><p>O Sonora envia estatísticas e termos filtrados. Gravações e transcrições completas ficam no computador.</p><p class="muted">Usa sua chave do OpenRouter e pode ter custo.</p><div class="acoes">${bt("Cancelar")}${bt("Criar retrato", "p")}</div></div></section>
  <section><h2>Menu da lista</h2><div class="menu" style="position:static"><button>Copiar esta página</button><button>Gravações interrompidas (2)</button><hr><button class="red">Limpar histórico</button></div></section>
  <section><h2>Estado no topo</h2>${[["Gravando", `<span class="ponto"></span><span class="red">Gravando 0:12</span>${teclas("Ctrl", "B")}<span class="muted">encerra</span>`], ["Transcrevendo", `<span class="muted">Transcrevendo…</span>${teclas("Ctrl", "Q")}<span class="muted">cancela</span>`], ["Pronto", `<span class="muted">Pronto</span>${teclas("Ctrl", "B")}`]].map(([, h]) => `<div class="fila">${h}</div>`).join("")}</section>
</div></main>`;

// Sem ?tela, a janela aparece no tamanho real proposto (840 × 580); arraste o canto para testar outros.
if (!q.has("tela")) document.documentElement.classList.add("moldura");

function desenha() {
  document.documentElement.dataset.tema = S.tema;
  if (S.tela === "barra" || S.tela === "pecas") { document.body.innerHTML = `<div style="height:100vh;display:grid">${S.tela === "barra" ? barra() : pecas()}</div>`; return; }
  const miolo = PAG[S.tela] ? pagina(INS.some(([k]) => k === S.tela) ? INS : AJU) : ditados();
  const tam = document.querySelector(".app")?.getAttribute("style") || "";
  document.body.innerHTML = `<div class="app" style="${tam}">${topo()}${miolo}</div>`;
}
const adiciona = (t) => { t = t.trim(); if (t && !S.voc.includes(t)) S.voc = [...S.voc, t].sort((a, b) => a.localeCompare(b, "pt-BR")); S.termo = ""; };
function corrige(b, i) { const c = Object.assign(document.createElement("input"), { className: "campo", value: S.voc[i] }); c.setAttribute("aria-label", "Corrigir termo"); b.replaceWith(c); c.focus(); let fim = false; const fecha = (ok) => { if (fim) return; fim = true; if (ok && c.value.trim()) S.voc[i] = c.value.trim(); setTimeout(desenha); }; c.onblur = () => fecha(true); c.onkeydown = (e) => { if (e.key === "Enter") fecha(true); if (e.key === "Escape") fecha(false); }; }
addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) { if (S.menu) { S.menu = false; desenha(); } return; }
  const d = b.dataset; const menu = S.menu; S.menu = false; S.salvo = false;
  if ("ir" in d) S.tela = d.ir; else if ("chave" in d) S.chave = d.chave; else if ("salvar" in d) { S.chave = ""; S.salvo = true; }
  else if ("novo" in d) adiciona(S.termo); else if ("sugere" in d) adiciona(d.sugere); else if ("tira" in d) S.voc.splice(+d.tira, 1);
  else if ("termo" in d) { corrige(b, +d.termo); return; }
  else if ("sel" in d) { S.sel = +d.sel; S.tela = "ditados"; }
  else if ("menu" in d) S.menu = !menu;
  else if ("on" in d) S.on[d.on] = !S.on[d.on];
  else if ("op" in d) { const [k, i] = d.op.split(":"); S.op[k] = +i; if (k === "tema") S.tema = i === "2" ? "escuro" : i === "1" ? "claro" : matchMedia("(prefers-color-scheme: dark)").matches ? "escuro" : "claro"; }
  else if ("copiar" in d) { navigator.clipboard?.writeText(F[S.sel][3]).catch(() => {}); b.textContent = "Copiado"; return; }
  else if (!menu) return;
  desenha();
});
addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.id === "termo") { adiciona(S.termo); desenha(); document.getElementById("termo").focus(); } if (e.key === "Escape" && S.menu) { S.menu = false; desenha(); document.querySelector("[data-menu]")?.focus(); } });
addEventListener("input", (e) => { const id = e.target.id; if (id !== "busca" && id !== "termo") return; const p = e.target.selectionStart; S[id] = e.target.value; desenha(); const c = document.getElementById(id); c.focus(); c.setSelectionRange(p, p); });
desenha();
