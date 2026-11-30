# Recibo de desperdício

- Nível: 1 (um comportamento novo sob a resposta; sem banco, flow ou plugin; toca contrato de wire e settings)
- Etapa: 4 de 4 Entregar (PR em rascunho)
- Próximo passo: QA do Renan no app real (turno com Opus lendo o mesmo arquivo 3 vezes) · com você
- Branch e PR: t3/recibo-desperdicio-tokens · #234 (rascunho)
- Protótipo: sem protótipo (linha recolhível no padrão da meta da resposta)
- Go: dispensado no nível 1; trabalho autônomo pedido pelo orquestrador em 30/11/2026 01:00 (Renan dormindo)
- PROD: não se aplica (fork; PR só em rascunho)
- Atualizado: 30/11/2026 05:12

## Decisões

| Data  | Decisão                                                                 | Por quê                                                                                | Quem decidiu  |
| ----- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------- |
| 30/11 | Regras ficam em `wasteReceipt` no `settings.json` do servidor           | O arquivo já é vigiado e recarregado sem build; vale por ambiente (remoto incluso)     | IA (autônomo) |
| 30/11 | Detecção no cliente (`client-runtime`), servidor só manda `outputBytes` | A saída é omitida no wire; um número por item é o mínimo para medir sem mandar a saída | IA (autônomo) |
| 30/11 | Leitura repetida conta mesmo arquivo **e** mesmo trecho                 | Ler trechos diferentes de um arquivo grande é o comportamento certo, não desperdício   | IA (autônomo) |
| 30/11 | Sem achados, nada aparece                                               | Recibo vazio é ruído em toda resposta                                                  | IA (autônomo) |
| 30/11 | Sem incremento de versão de build                                       | A versão do fork segue o release do upstream; nenhum PR do fork incrementa             | IA (autônomo) |
| 30/11 | Mobile fica fora (lógica compartilhada pronta)                          | Escopo enxuto; a tela do mobile é outra superfície                                     | IA (autônomo) |
| 30/11 | Resumo semanal no `token-report.py` vira proposta no PR                 | O script fica fora do repo                                                             | Orquestrador  |
| 30/11 | `estado.md` vai na branch, mas sai antes do merge                       | AGENTS.md proíbe notas de trabalho na main; o processo pede o estado na branch         | IA (autônomo) |

## Tarefas e provas

| #   | Tarefa                          | Depende de | Cenário (ação → resultado)                                             | Prova                            | Nível | Resultado                                                                                                                    |
| --- | ------------------------------- | ---------- | ---------------------------------------------------------------------- | -------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1   | `outputBytes` no wire           | —          | saída omitida → item traz o tamanho                                    | teste do WireProjection          | 4     | feito: 19/19 em `WireProjection.test.ts`                                                                                     |
| 2   | Detector + regras               | 1          | turno com leituras repetidas, saída grande e Opus em busca → 3 achados | teste unitário                   | 4     | feito: 6/6 em `wasteReceipt.test.ts`                                                                                         |
| 3   | Linha recolhível sob a resposta | 2          | abrir o recibo → lista onde e por quê                                  | print antes/depois no dev server | 3     | parcial: 2/2 no teste de navegador (Chromium) com prints; falta print no app real (RAM da máquina no limite, sem dev server) |

## Pendências e fora de escopo

- Mobile.
- Print no app real com turno de verdade (dev server não foi tentado: 12 GB de RAM com swap quase cheio e 15 sessões abertas).
- Resumo semanal no `~/.claude/scripts/token-report.py` (proposta no PR).

## Retro

-
