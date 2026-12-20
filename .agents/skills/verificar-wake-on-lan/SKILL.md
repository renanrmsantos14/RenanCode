---
name: verificar-wake-on-lan
description: "Verifica o ligar/desligar sob demanda de uma máquina: KeepAwake segurando o sono com tarefa agendada em até 30 min, alvo Wake-on-LAN no descritor (setting allowWakeOnLan), PeerLinks guardando wake_json e enviando o magic packet (peerLinks.wake), e o botão Ligar no aviso de máquina offline do chat. Use após mudar apps/server/src/peer/WakeOnLan*, apps/server/src/background/KeepAwake*, o wake em PeerLinks ou useWakeEnvironment/useSystemComposerBanners."
---

# Verificar Wake-on-LAN e suspensão por ociosidade

## Cobre

- Servidor alvo (a máquina que dorme): setting `allowWakeOnLan` publica `wakeOnLan` (MACs e broadcasts das placas reais, sem bridges virtuais) no descritor; KeepAwake segura o inibidor enquanto houver run ativo ou tarefa agendada habilitada vencendo em até 30 min (ignora tarefa presa em `running`).
- Servidor vizinho (quem acorda): `PeerLinks` grava `wake_json` ao vincular, listar ou resolver o peer, e esquece quando o peer desliga o toggle; `peerLinks.wake` manda o magic packet (porta 9 e 7, broadcasts + 255.255.255.255) e falha se nenhum pacote saiu.
- Web: aviso "X está offline" mostra **Ligar** quando um ambiente conectado tem vínculo com `canWake`; após enviar, pede reconexão em 8, 20 e 45 s.

## Testes (sem UI)

- Em `apps/server`: `vp test run src/peer/WakeOnLan.test.ts src/peer/PeerLinks.test.ts src/background/KeepAwake.test.ts`.
- Esperado: pacote de 102 bytes; interfaces virtuais e sem MAC fora; `canWake` false → true → false conforme o descritor do peer; `wake` sem alvo dá `incompatible`; tarefa em 29 min segura, 31 min não, desabilitada não.
- Conhecido na VM cloud: 2 testes de nome de host em `PeerLinks.test.ts` falham também sem a mudança (resolução de nome).

## Roteiro real (só local, duas máquinas na mesma rede)

1. Na máquina alvo: BIOS com WoL (Gigabyte: ErP Disabled, Resume by PCI-E Enabled), `nmcli connection modify <cabo> 802-3-ethernet.wake-on-lan magic`, e Settings → Maintenance → **Allow linked machines to wake this one** ligado.
2. Na vizinha (vinculada à alvo): abrir Settings → Linked environments uma vez (grava o alvo).
3. `systemctl suspend` na alvo. No web, abrir uma thread da alvo: aviso offline com **Ligar**. Clicar. Esperado: toast "Ligando X", máquina acorda e o chat reconecta em até ~1 min.
4. Com agente rodando na alvo, a suspensão automática do SO não dispara (`systemd-inhibit --list` mostra o inibidor do T3).

## Limites

- A VM cloud não prova o acordar real nem o botão com duas máquinas: pedir sessão local.
- Nunca tocar `~/.t3/userdata`.
