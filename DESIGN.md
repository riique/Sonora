---
name: Sonora
description: O texto é a interface. Simples, direto, sem enfeite.
colors:
  background: "#ffffff"
  fill: "#f3f3f3"
  line: "#e5e5e5"
  line-strong: "#cfcfcf"
  muted: "#666666"
  ink: "#111111"
  on-ink: "#ffffff"
  red: "#c62f2b"
  green: "#1f7a45"
  dark-background: "#141414"
  dark-fill: "#202020"
  dark-line: "#2c2c2c"
  dark-line-strong: "#474747"
  dark-muted: "#a0a0a0"
  dark-ink: "#ededed"
  dark-on-ink: "#141414"
  dark-red: "#ff7068"
  dark-green: "#5cc283"
typography:
  large:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "20px"
    fontWeight: 600
    lineHeight: 1.4
  reading:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.67
  heading:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.6
  body:
    fontFamily: "Segoe UI Variable Text, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.54
rounded:
  key: "4px"
  control: "6px"
  float: "8px"
  bar: "18px"
components:
  button:
    height: "32px"
    padding: "0 12px"
    rounded: "{rounded.control}"
  field:
    height: "32px"
    padding: "0 10px"
    rounded: "{rounded.control}"
  dictation-bar:
    height: "36px"
    rounded: "{rounded.bar}"
---

# Design System: Sonora

## Princípio

O texto é a interface. A janela existe para ler, copiar e corrigir o que foi ditado, e para ajustar o que precisa. Uma coisa por vez, sempre no mesmo lugar, com nome.

Os valores vivem em `src/index.css`. O protótipo aprovado está em `docs/redesign/`.

## Janela

- Abre em **840×580**; mínimo de 720×480. O desenho é pensado para esse tamanho, não para tela cheia.
- **Barra superior (44px):** marca, três abas (Ditados, Insights, Ajustes), estado da gravação com o atalho que vale naquele momento, e os controles da janela. As áreas vazias arrastam a janela.
- **Ditados:** lista à esquerda, leitura à direita, áudio no pé. Transcrever arquivo, gravações interrompidas e liberar espaço abrem na área de leitura.
- **Insights e Ajustes:** menu de texto à esquerda (160px) e páginas curtas. Cada página deve caber na janela padrão; conteúdo que não cabe vira outra página ou uma área recolhida, nunca uma coluna a mais.

## Cor

Preto, cinza e branco. O tema segue o Windows por padrão.

- **Vermelho:** gravação em andamento, falha e exclusão.
- **Verde:** confirmação de que algo foi salvo ou concluído.
- Nada de laranja, gradiente, brilho ou cor de marca. Texto nunca é mais claro que `muted`, que mantém contraste de pelo menos 4,5:1 nos dois temas.

## Texto

Três tamanhos e dois pesos (400 e 600), sempre em Segoe UI.

- **20px:** números e avisos grandes.
- **15px:** leitura do ditado, marca e título de grupo.
- **13px:** todo o resto.

Frases curtas, em português, sem termo técnico quando há palavra comum. A descrição de um ajuste diz o efeito dele em uma linha.

## Componentes

- **Linha (`Row`):** rótulo e descrição à esquerda, valor ou controle à direita, fio embaixo. É a peça de Ajustes e Insights.
- **Grupo (`Group`):** título de 15px e linhas. As linhas dividem a altura que sobra na página.
- **Botão:** 32px de altura. Um primário (preto) por área. Discreto (`quiet`) para ações repetidas em lista.
- **Menu "Mais":** ações secundárias, com nome e sem ícone. A destrutiva fica por último, em vermelho, depois de um fio.
- **Ícones:** só onde o símbolo é universal: controles da janela, tocar e pausar, parar, fechar, mostrar senha.
- **Sombra:** só no que flutua (menu, aviso, diálogo).

## Barra de ditado

Sempre preta e com 36px de altura em todos os estados, porque flutua sobre qualquer aplicativo; só a largura muda. As larguras existem em três lugares que precisam concordar: `src/index.css`, `src/gadget/machine.ts` e `src-tauri/src/lib.rs`. Um teste confere.

## Não fazer

- Não juntar várias páginas em uma tela só para preencher espaço.
- Não esconder ação atrás do mouse: o que existe está visível ou no menu "Mais".
- Não usar cartões, caixa dentro de caixa ou ícone decorativo.
- Não criar um quarto tamanho de letra.
