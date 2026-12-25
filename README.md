<p align="center">
  <img src="./.github/readme/renancode-banner.svg" width="100%" alt="RenanCode: todos os seus agentes de código numa interface só" />
</p>

<p align="center"><strong>Na mesa, no navegador e no bolso.</strong></p>

<p align="center">
  <a href="https://github.com/renanrmsantos14/RenanCode/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/renanrmsantos14/RenanCode?label=desktop&style=flat-square" /></a>
  <a href="https://github.com/renanrmsantos14/RenanCode/releases?q=android"><img alt="Android" src="https://img.shields.io/badge/android-APK-3DDC84?style=flat-square&logo=android&logoColor=white" /></a>
  <a href="./LICENSE"><img alt="Licença MIT" src="https://img.shields.io/badge/licen%C3%A7a-MIT-blue?style=flat-square" /></a>
  <img alt="Node 26" src="https://img.shields.io/badge/node-26-339933?style=flat-square&logo=node.js&logoColor=white" />
</p>

<p align="center">
  <a href="#instalação"><strong>Instalar</strong></a> ·
  <a href="#o-que-o-renancode-tem-a-mais">Diferenciais</a> ·
  <a href="#como-funciona">Arquitetura</a> ·
  <a href="#desenvolvimento">Desenvolver</a> ·
  <a href="./docs/README.md">Docs</a>
</p>

> [!NOTE]
> O RenanCode é um **fork não oficial** baseado no código-fonte do [T3 Code](https://github.com/pingdotgg/t3code). Não tem afiliação, endosso nem manutenção da T3 Tools, Inc. Veja [Créditos e marcas](#créditos-e-marcas).

---

O RenanCode roda os agentes de código que já estão na sua máquina e dá a eles uma interface rápida. Você começa uma thread no computador, aprova o próximo comando pelo celular e manda a tarefa pesada para uma sessão na nuvem sem sair do chat.

Funciona com **Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot** e qualquer agente [ACP](./docs/user/providers-acp.md). Se o agente está instalado e logado, o RenanCode controla.

## Por que usar

|                                  |                                                                                             |
| -------------------------------- | ------------------------------------------------------------------------------------------- |
| 💳 **Suas assinaturas**          | Nada de revenda de tokens. Ele usa os agentes em que você já está logado.                   |
| 🔀 **Todos os agentes juntos**   | Troque de modelo no meio da thread. Deixe o Claude passar uma tarefa para o Codex.          |
| 🖥️📱 **Desktop, web e celular**  | Um servidor, e todos os clientes veem as mesmas threads.                                    |
| 🌐 **Pronto para acesso remoto** | Rede local, Tailscale ou túnel. Os agentes rodam em qualquer máquina.                       |
| 🌿 **Git embutido**              | Cada thread pode ter seu worktree. Revise o diff, faça commit, push e abra o PR num clique. |
| ⚡ **Rápido**                    | Desempenho é requisito. Frame perdido é bug.                                                |

## O que o RenanCode tem a mais

Tudo do upstream continua aqui, sincronizado com frequência. Em cima disso:

### ☁️ Claude cloud integrado

- **Sessões Claude cloud direto do composer.** A thread mostra _Working_ e _Done_ como uma thread local, com link para abrir a sessão no navegador.
- **Roteamento automático.** No modo _Automático_, um classificador decide se a tarefa roda na sua máquina ou na nuvem. Tarefas que dependem de algo local ficam local.
- **Clone de repositórios extras** e balanceamento de carga entre sessões, configurados em _Labs_ (também no celular).

### 🖱️ Computer use

Ferramentas MCP `computer_*` deixam o agente ver e controlar a tela do host, inclusive no **Windows com vários monitores**. Uma faixa no chat avisa quando o agente está no controle, e dá para desligar em _Configurações › Devices_.

### 📊 Controle de custo e uso

- **Medidor de limites** no composer (ex.: `Claude 39/60`), com meta diária por dia útil e detalhe em `/usage-limits`.
- **Recibo de desperdício** sob cada resposta: aponta leitura repetida de arquivo, saída grande sem filtro e modelo caro usado em busca simples.

### 🖼️ Revisão visual

- **Modo revisão:** clique numa imagem ou vídeo do chat e ele abre grande, com o chat ao lado. Setas navegam pela thread, dá para desenhar por cima e responder sem sair.
- **Comparar e decidir (`html_variants`):** o agente mostra de 2 a 26 variações de HTML ou mockup lado a lado e você escolhe uma.

### 🧭 Fluxo de trabalho

- **Checklist por projeto** no painel direito: módulos, itens, prazos, filtros por mês e atrasados em vermelho.
- **Caixa de decisões:** perguntas e aprovações de todas as threads num lugar só. As perguntas também podem ir para o painel lateral.
- **Plano da tarefa** preso acima do composer, atualizado pelo próprio agente.
- **Fila de mensagens reordenável** (arrastar, teclado) no web e no celular.
- **Sugestão de próxima mensagem:** aperte `Tab` para aceitar.
- **MCP sob demanda:** a thread começa sem servidores MCP e você liga só os que precisa.

### 📦 Distribuição própria

- **Instalador Windows e AppImage Linux** gerados a cada push na `main`, com atualização automática.
- **APK Android** que se atualiza sozinho a partir dos releases do fork.

## Instalação

### Desktop

Baixe o último release em **[Releases](https://github.com/renanrmsantos14/RenanCode/releases/latest)**:

| Plataforma  | Arquivo      | Observação                                                                                             |
| ----------- | ------------ | ------------------------------------------------------------------------------------------------------ |
| Windows x64 | `*.exe`      | Instalador não assinado: no aviso do SmartScreen, clique em _Mais informações › Executar assim mesmo_. |
| Linux x64   | `*.AppImage` | `chmod +x ./*.AppImage` e execute o arquivo.                                                           |
| macOS       | —            | Ainda sem build do fork. Rode [a partir do código](#desenvolvimento).                                  |

O app avisa e instala sozinho quando sai uma versão nova.

### Android

Baixe o APK mais recente nos [releases `android-v*`](https://github.com/renanrmsantos14/RenanCode/releases?q=android) e instale. As próximas versões chegam pelo próprio app. Para conectar ao computador, siga [acesso remoto](./docs/user/remote-access.md).

### Logue num agente

O RenanCode precisa de pelo menos um agente instalado e logado. Por exemplo:

```bash
# Claude Code
claude auth login

# Codex CLI
codex login
```

[Configuração de providers](./docs/user/install.md#providers) tem o passo a passo de cada um.

## Como funciona

```mermaid
flowchart LR
  subgraph Clientes
    D[Desktop<br/>Electron]
    W[Web]
    M[Celular<br/>React Native]
  end

  subgraph Host["Sua máquina"]
    S[Servidor Node<br/>WebSocket + orquestração]
    A1[Claude Code]
    A2[Codex]
    A3[Cursor, OpenCode,<br/>Grok, ACP…]
    G[(Git worktrees)]
  end

  C[Claude cloud]

  D & W & M <-->|WebSocket<br/>local, Tailscale ou túnel| S
  S --> A1 & A2 & A3
  S --> G
  S -.->|roteamento automático| C
```

- **`apps/server`**: servidor WebSocket com orquestração por eventos, adapters de cada provider e checkpoints.
- **`apps/web`**: UI em React/Vite. **`apps/desktop`** empacota a web com o servidor. **`apps/mobile`** é o app React Native.
- **`packages/contracts`**: contratos do protocolo, compartilhados por servidor e clientes.
- **`packages/client-runtime`**: conexão e estado compartilhados entre web e celular.

A [visão geral da arquitetura](./docs/internals/01_architecture.md) entra nos detalhes.

## Desenvolvimento

Pré-requisitos: **Node 26** e [Vite+](https://vite.plus) (`vp`).

```bash
git clone https://github.com/renanrmsantos14/RenanCode.git
cd RenanCode
vp i          # instala as dependências
vp run dev    # servidor + web
```

Outros alvos: `vp run dev:desktop` (Electron), `vp run dev:server`, `vp run dev:web`. O celular está em [`apps/mobile/README.md`](./apps/mobile/README.md).

`vp run dev` registra o provider **Replay (dev)**, que reproduz transcrições gravadas sem gastar tokens. Use-o para testar a UI.

O [runbook de desenvolvimento](./docs/operations/00_development.md) cobre portas, dados de teste, builds de desktop e o compartilhamento via `--share`. Quem usa agentes no repositório deve ler o [`AGENTS.md`](./AGENTS.md) antes.

### Sincronização com o upstream

O fork acompanha o T3 Code de perto. As atualizações entram por PRs `chore: sync upstream <versão>`, e as mudanças próprias do fork ficam em commits separados para facilitar o merge.

## Documentação

- [Instalação e primeiro uso](./docs/user/install.md)
- [Acesso remoto pelo celular ou outra máquina](./docs/user/remote-access.md)
- [Modos de permissão](./docs/user/permission-modes.md)
- [Controle de versão](./docs/user/source-control.md)
- [Agentes externos via MCP](./docs/user/outside-agents.md)
- [Perguntas frequentes](./docs/user/faq.md)

[Todas as docs](./docs/README.md). Boa parte delas vem do upstream e ainda cita o nome original.

## Créditos e marcas

O RenanCode é um fork não oficial baseado no código-fonte do [T3 Code](https://github.com/pingdotgg/t3code), criado pela T3 Tools, Inc. Obrigado ao time do T3 Code por abrir o código.

O código está sob a [licença MIT](./LICENSE). A licença cobre **apenas o código-fonte**. Os nomes T3 Code, T3 Connect e T3 Tools, além de logos, ícones e identidade visual, pertencem à T3 Tools, Inc. e não fazem parte deste projeto. Veja o [TRADEMARK.md](./TRADEMARK.md).

<p align="center">
  <img src="./.github/readme/renancode-logo.png" width="64" height="64" alt="Logo do RenanCode" />
</p>
