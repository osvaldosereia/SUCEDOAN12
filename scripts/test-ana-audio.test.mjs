import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { audioMediaId, cleanTranscript, MAX_AUDIO_BYTES, transcribeBytes, transcribeInboundAudio } from "../supabase/functions/_shared/ana-audio-v1.mjs";
import { buildAnaDryRunInput, ANA_DRY_RUN_INSTRUCTIONS } from "../supabase/functions/_shared/ana-policy-v1.mjs";
import { shouldSendAnaLiveReply } from "../supabase/functions/_shared/ana-live-policy-v1.mjs";

const message = { metadata: { media: { provider_media_id: "28501921856147782", mime_type: "audio/ogg; codecs=opus" } } };
const okInfo = async () => ({ url: "https://lookaside.fbsbx.com/x", fileSize: 1000 });
const okAudio = async () => new Response(new Uint8Array([79, 103, 103, 83, 0, 1, 2]), { status: 200 });

test("transcrição limpa: só aceita texto com letras", () => {
  assert.equal(cleanTranscript("  Oi, bom dia! \n Quero  uma cesta. "), "Oi, bom dia! Quero uma cesta.");
  assert.equal(cleanTranscript("... ... ♪"), "");
  assert.equal(cleanTranscript(""), "");
  assert.equal(audioMediaId(message), "28501921856147782");
  assert.equal(audioMediaId({ metadata: {} }), "");
});

test("baixa o áudio da Meta, manda à OpenAI e devolve o texto", async () => {
  let call;
  const fetchFn = async (url, init) => { call = { url, headers: init.headers, form: init.body }; return new Response(JSON.stringify({ text: "Quero a cesta grande para segunda." }), { status: 200 }); };
  const result = await transcribeInboundAudio({ message, apiKey: "sk-test", accessToken: "tok", graphVersion: "v23.0", fetchFn, mediaInfoFn: okInfo, mediaResponseFn: okAudio });
  assert.equal(result.ok, true);
  assert.equal(result.text, "Quero a cesta grande para segunda.");
  assert.equal(call.url, "https://api.openai.com/v1/audio/transcriptions");
  assert.equal(call.headers.Authorization, "Bearer sk-test");
  assert.equal(call.form.get("language"), "pt");
  assert.equal(call.form.get("model"), "gpt-transcribe");
});

test("se o modelo escolhido não existe, tenta o modelo de reserva", async () => {
  const models = [];
  const fetchFn = async (url, init) => {
    const model = init.body.get("model");
    models.push(model);
    return model === "gpt-4o-mini-transcribe" ? new Response(JSON.stringify({ text: "Bom dia" }), { status: 200 }) : new Response("{}", { status: 404 });
  };
  const result = await transcribeInboundAudio({ message, apiKey: "k", accessToken: "t", graphVersion: "v23.0", fetchFn, mediaInfoFn: okInfo, mediaResponseFn: okAudio });
  assert.deepEqual(models, ["gpt-transcribe", "gpt-4o-mini-transcribe"]);
  assert.equal(result.ok, true);
});

test("falhas viram erro claro, sem texto inventado", async () => {
  const tooBig = await transcribeInboundAudio({ message, apiKey: "k", accessToken: "t", graphVersion: "v23.0", mediaInfoFn: async () => ({ url: "https://lookaside.fbsbx.com/x", fileSize: MAX_AUDIO_BYTES + 1 }), mediaResponseFn: okAudio });
  assert.deepEqual([tooBig.ok, tooBig.error], [false, "audio_too_large"]);
  const noId = await transcribeInboundAudio({ message: { metadata: {} }, apiKey: "k", accessToken: "t", graphVersion: "v23.0" });
  assert.equal(noId.error, "audio_without_media_id");
  const empty = await transcribeBytes({ apiKey: "k", bytes: new Uint8Array([1]), model: "m", fetchFn: async () => new Response(JSON.stringify({ text: "..." }), { status: 200 }) });
  assert.equal(empty.error, "transcription_empty");
  const down = await transcribeBytes({ apiKey: "k", bytes: new Uint8Array([1]), model: "m", fetchFn: async () => { throw new Error("rede"); } });
  assert.equal(down.ok, false);
  const noKey = await transcribeBytes({ apiKey: "", bytes: new Uint8Array([1]), model: "m" });
  assert.equal(noKey.error, "missing_openai_api_key");
  const failedDownload = await transcribeInboundAudio({ message, apiKey: "k", accessToken: "t", graphVersion: "v23.0", mediaInfoFn: async () => { throw new Error("meta_media_info_http_404"); } });
  assert.deepEqual([failedDownload.ok, failedDownload.error], [false, "meta_media_info_http_404"]);
});

test("a IA sabe que é transcrição e o áudio exige mais confiança para responder sozinha", () => {
  assert.equal(buildAnaDryRunInput({ inboundText: "x", operationalContext: { inbound_kind: "audio_transcript" } }).operational_context.inbound_kind, "audio_transcript");
  assert.equal(buildAnaDryRunInput({ inboundText: "x" }).operational_context.inbound_kind, "text");
  assert.match(ANA_DRY_RUN_INSTRUCTIONS, /audio_transcript/);
  assert.equal(shouldSendAnaLiveReply({ decision: "suggest", confidence: 0.87, responseText: "Oi" }), true);
  assert.equal(shouldSendAnaLiveReply({ decision: "suggest", confidence: 0.87, responseText: "Oi", minConfidence: 0.9 }), false);
});

test("o worker tem chave de emergência do áudio e encaminha para humano se a transcrição falhar", () => {
  const worker = readFileSync(new URL("../supabase/functions/whatsapp-ana-worker-v1/index.ts", import.meta.url), "utf8");
  assert.match(worker, /ANA_AUDIO/);
  assert.match(worker, /audio_transcription_failed/);
  assert.match(worker, /AUDIO_MIN_CONFIDENCE/);
  assert.match(worker, /ANA_TRANSCRIBE_MODEL/);
});

test("a migração que liga o áudio na fila da ANA está no repositório", () => {
  const sql = readFileSync(new URL("../supabase/migrations/20261129143418_ana_enqueue_live_job_accepts_audio_v1.sql", import.meta.url), "utf8");
  assert.match(sql, /v_message\.message_type='audio'/);
  assert.match(sql, /provider_media_id/);
});
