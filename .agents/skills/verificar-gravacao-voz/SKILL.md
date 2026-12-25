---
name: verificar-gravacao-voz
description: "Verifica que nenhum áudio gravado por voz se perde: falha, queda de conexão, app fechado, reenvio automático, compartilhar/salvar e descartar com confirmação. Use após mudar VoiceInputController, remoteTranscriber, recordingParts (divisão em partes), keptVoiceRecording (mobile), voiceInputSession ou useComposerVoiceInput (web), VoiceInputErrorPill, ComposerDictationControl ou o limite de corpo de /api/voice."
---

# Verificar gravação de voz

## Cobre

- Núcleo: `packages/client-runtime/src/voice-input` (guardar, reenviar, descartar).
- Mobile: `apps/mobile/src/features/voice-input`. Web: `apps/web/src/speech` e `apps/web/src/components/chat/voice` (dois caminhos de gravação diferentes; teste os dois).

## Roteiro

1. Testes: `vp test run packages/client-runtime/src/voice-input` e, em `apps/mobile`, `vp test run src/features/voice-input src/reactCompilerCoverage.test.ts`. Os `*.browser.test.*` da web só rodam no CI.
2. Áudio longo: grave 5 minutos. `POST /api/voice/transcriptions` responde 200; 413 no log do servidor quer dizer limite de corpo baixo demais.
   Acima de 5 minutos o áudio vai em partes: o log mostra um `POST` por parte, em sequência. Para conferir os cortes sem aparelho, gere um m4a de ~1 h com GStreamer (`voaacenc ! mp4mux`), passe por `splitMp4Recording` e decodifique cada parte (`qtdemux ! aacparse ! avdec_aac`): a soma, menos um quadro por corte, é a duração original.
3. Sem conexão: grave, ligue o modo avião, finalize. A pílula diz que o áudio está salvo; religue e o texto entra sozinho.
4. Sem conexão, feche o app à força e abra de novo: a gravação reaparece.
5. Na falha: Tentar de novo, Compartilhar/Salvar abre um arquivo tocável, Descartar pede confirmação. Cancelar nunca apaga áudio já finalizado.
6. Com áudio guardado, abra outro rascunho e grave: o app oferece o áudio antigo antes de gravar por cima.

## Limites

- Emulador não prova microfone nem modo avião reais; use um aparelho.
- A web guarda o áudio na memória da aba: recarregar a página apaga.
