---
name: verificar-sidebar-subsessoes
description: "Verifica subsessões aninhadas sob a thread mãe na sidebar web: seta recolhível, grupos Subsessões e Subagentes, Soltar da mãe, arquivar em cascata e o diálogo Parar e arquivar. Use após mudar lineage.subsession, thread.lineage.set, forParent do t3_thread_launch, subsessionUnderParentAtom, useSubsessionRows, SidebarThreadRow (subsessionDepth), SidebarSubagentList, SubsessionArchiveDialog ou a cascata de arquivamento no Orchestrator."
---

# Verificar subsessões na sidebar

## Roteiro

1. Scenario (`scripts/scenarios/subsessions-nest-under-parent.e2e.ts`, padrão de fork em `renamed-fork-keeps-its-name.e2e.ts`) com provedor `Replay (dev)`: uma mãe, um fork dela e uma thread lançada com `forParent: true`; prove com `vp run scenarios:prove` (na nuvem, skill `prova-video-nuvem`).
2. A mãe ganha a seta; aberta, mostra o grupo "Subsessões" (recuo 48px) e, se houver subagentes, "Subagentes · N". As filhas não aparecem soltas na raiz.
3. Navegar para uma subsessão abre a seta da mãe sozinha. Setas do teclado passam pelas subsessões visíveis logo depois da mãe.
4. Mãe escondida (snoozed, prateleira fechada): a subsessão volta para a raiz, não some.
5. Menu da subsessão › "Soltar da mãe": ela volta para a raiz e não volta a aninhar sozinha.
6. Arquivar a mãe com uma filha rodando: aparece "Parar e arquivar" / "Cancelar". Confirmar arquiva as duas; desarquivar a mãe restaura a filha.
7. Contra um servidor sem `capabilities.subsessions`: lista plana, sem "Soltar" e sem o diálogo.

## Limites

- Lançar com `forParent` exige um agente real ou o comando `thread.lineage.set` direto no Scenario.
- O diálogo só renderiza na janela principal.

## Mobile (React Native, `apps/mobile`)

Só prova em aparelho (POCO); a nuvem não roda mobile. O `apps/mobile-nitro` tem verificação própria.

1. Lista da home e sidebar do tablet: sob a mãe aparece a linha "Subsessões" com seta (`Mostrar/Ocultar subsessões`), contagem e ponto de trabalho se alguma roda. Aberta, as filhas vêm recuadas, com status, toque abre e o menu é o mesmo. Depois delas, o grupo "Subagentes · N" (e "· M em execução").
2. A escolha de abrir/fechar fica em memória por thread (sai ao reiniciar o app); sem escolha, segue `subsessionsOpenThemselves`.
3. Menu nativo (segurar) de uma subsessão › "Soltar da mãe": a thread vira raiz e não aninha de novo.
4. Arquivar a mãe com filha rodando: alerta "N subsessões em execução" com "Cancelar" / "Parar e arquivar"; confirmar interrompe, espera ficar ociosa e arquiva. Arquivar em lote não passa pelo alerta.
5. Servidor sem `capabilities.subsessions`, ou busca ativa: lista plana, sem linha de subsessões e sem "Soltar da mãe".
