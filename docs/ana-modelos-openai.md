# Modelos da OpenAI usados pela ANA

Conferido em 29/11/2026, direto na lista de modelos da conta (o campo `shutdown_date` mostra quando cada modelo sai do ar).

| Uso | Modelo | Situação |
|---|---|---|
| Cérebro da ANA (respostas) | `gpt-6-luna` | Sem data de desativação. Fixado no segredo `ANA_OPENAI_MODEL`. |
| Transcrição dos áudios recebidos | `gpt-transcribe` | Sem data de desativação. É o padrão. Reserva: `gpt-4o-mini-transcribe`. Segredo opcional: `ANA_TRANSCRIBE_MODEL`. |
| Voz da resposta em áudio | `gpt-audio-1.5`, voz `cedar` (masculina; trocável em Admin › WhatsApp › ANA › Voz da Ana), formato `opus` | Sem data de desativação. Testado: sai em Ogg/Opus, o formato da mensagem de voz do WhatsApp. |

## Modelos a evitar (saem do ar)

| Modelo | Sai do ar em |
|---|---|
| `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts` (e versões datadas) | 06/01/2027 |
| `gpt-audio`, `gpt-audio-mini`, `gpt-realtime`, `gpt-realtime-mini` | 20/01/2027 |
| `gpt-4o-mini-transcribe` (versão de 2025-03-20) | 20/01/2027 |
| `whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe`, `gpt-4o-transcribe-diarize` | 26/02/2027 |
| `gpt-5`, `gpt-5-mini`, `gpt-5-nano`, `o3` | 11/12/2026 |
| `gpt-4o`, `gpt-4.1` e versões `mini` | 14/01/2027 |

## Como conferir de novo

A lista de modelos da conta (`GET /v1/models`) traz `shutdown_date` por modelo. Vale repetir a conferência antes de qualquer data acima e a cada troca de modelo.

## Resposta em áudio (voz)

- Só responde em áudio quem mandou áudio. Respostas com número, valor, data, link ou Pix vão **também por texto**.
- Modelo `gpt-audio-1.5`, voz `cedar` (masculina; trocável em Admin › WhatsApp › ANA › Voz da Ana), formato opus, enviado como mensagem de voz do WhatsApp.
- Se a voz falhar por qualquer motivo, a ANA envia o texto normalmente. Se o envio do áudio ficar incerto (Meta pode ter entregue), o texto não é reenviado.
- Chaves (segredos do Supabase): `ANA_VOICE` = `off` (padrão), `test` (só números em `ANA_VOICE_TEST_NUMBERS`, separados por vírgula) ou `on` (todos). Opcionais: `ANA_VOICE_MODEL`, `ANA_VOICE_NAME`.
- O texto falado fica guardado em `metadata.transcript` da mensagem e uma cópia do áudio fica 30 dias no Admin.
