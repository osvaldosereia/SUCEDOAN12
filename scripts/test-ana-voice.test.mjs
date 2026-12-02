import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  canSpeak, isOggOpus, isTestNumber, narrationInput, needsTextCompanion, synthesizeVoice, voiceAllowed, voiceMode, voiceName,
} from "../supabase/functions/_shared/ana-voice-v1.mjs";

const oggBytes = () => { const bytes = new Uint8Array(200); bytes.set([0x4f, 0x67, 0x67, 0x53]); return bytes; };
const b64 = (bytes) => Buffer.from(bytes).toString("base64");

test("chave ANA_VOICE: desligada por padrão; 'test' só para números de teste; 'on' para todos", () => {
  assert.equal(voiceMode(undefined), "off");
  assert.equal(voiceMode("qualquer"), "off");
  assert.equal(voiceAllowed({ mode: "off", phone: "+5565998150975", testNumbers: "65998150975" }), false);
  assert.equal(voiceAllowed({ mode: "test", phone: "+5565998150975", testNumbers: "" }), false);
  assert.equal(voiceAllowed({ mode: "test", phone: "+5565998150975", testNumbers: "65 99815-0975, 65984491018" }), true);
  assert.equal(voiceAllowed({ mode: "test", phone: "+5565911112222", testNumbers: "65998150975" }), false);
  assert.equal(voiceAllowed({ mode: "on", phone: "+5565911112222", testNumbers: "" }), true);
  assert.equal(isTestNumber("", "65998150975"), false);
});

test("dados importantes (número, valor, link, Pix) também vão por texto", () => {
  assert.equal(needsTextCompanion("Claro! Pode contar com a gente. 😊"), false);
  assert.equal(needsTextCompanion("O pedido mínimo é de R$ 75,00."), true);
  assert.equal(needsTextCompanion("Nossa chave Pix é do celular."), true);
  assert.equal(needsTextCompanion("Acesse www.donaantonia.com.br"), true);
  assert.equal(needsTextCompanion("Entregamos até as 11h."), true);
});

test("só vira áudio resposta curta; voz aceita só as da lista", () => {
  assert.equal(canSpeak("Oi!"), true);
  assert.equal(canSpeak(""), false);
  assert.equal(canSpeak("a".repeat(601)), false);
  assert.equal(voiceName("SAGE"), "sage");
  assert.equal(voiceName("inventada"), "cedar");
  assert.match(narrationInput("Olá!"), /<texto>\nOlá!\n<\/texto>/);
  assert.equal(isOggOpus(oggBytes()), true);
  assert.equal(isOggOpus(new Uint8Array(200)), false);
});

test("gera a voz com gpt-audio-1.5, voz masculina cedar, formato opus", async () => {
  let call;
  const fetchFn = async (url, init) => { call = { url, headers: init.headers, body: JSON.parse(init.body) }; return new Response(JSON.stringify({ choices: [{ message: { audio: { data: b64(oggBytes()) } } }] }), { status: 200 }); };
  const result = await synthesizeVoice({ apiKey: "sk-test", text: "Olá! Tudo bem?", fetchFn });
  assert.equal(result.ok, true);
  assert.equal(isOggOpus(result.bytes), true);
  assert.equal(call.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(call.headers.Authorization, "Bearer sk-test");
  assert.equal(call.body.model, "gpt-audio-1.5");
  assert.deepEqual(call.body.modalities, ["text", "audio"]);
  assert.equal(call.body.audio.voice, "cedar");
  assert.equal(call.body.audio.format, "opus");
});

test("falha da voz nunca lança: devolve erro para a ANA voltar ao texto", async () => {
  assert.equal((await synthesizeVoice({ apiKey: "", text: "Oi" })).error, "missing_openai_api_key");
  assert.equal((await synthesizeVoice({ apiKey: "k", text: "a".repeat(700) })).error, "voice_text_not_speakable");
  assert.equal((await synthesizeVoice({ apiKey: "k", text: "Oi", fetchFn: async () => new Response("{}", { status: 500 }) })).error, "voice_http_error");
  assert.equal((await synthesizeVoice({ apiKey: "k", text: "Oi", fetchFn: async () => new Response(JSON.stringify({ choices: [{ message: {} }] }), { status: 200 }) })).error, "voice_empty");
  const notOgg = async () => new Response(JSON.stringify({ choices: [{ message: { audio: { data: b64(new Uint8Array(200)) } } }] }), { status: 200 });
  assert.equal((await synthesizeVoice({ apiKey: "k", text: "Oi", fetchFn: notOgg })).error, "voice_not_ogg");
  assert.equal((await synthesizeVoice({ apiKey: "k", text: "Oi", fetchFn: async () => { throw new Error("rede"); } })).ok, false);
});

test("worker: só áudio recebido gera voz, cai para texto na falha e não reenvia se o envio ficou incerto", () => {
  const worker = readFileSync("supabase/functions/whatsapp-ana-worker-v1/index.ts", "utf8");
  assert.match(worker, /if\(isAudio\)\{\s*const voice=await trySendVoice/);
  assert.match(worker, /featureMode\(db,'ANA_VOICE'\)/);
  assert.match(worker, /ops2_ana_begin_live_audio_send_v1/);
  assert.match(worker, /ops2_ana_accept_live_audio_outbound_v1/);
  assert.match(worker, /voice:true/);
  assert.match(worker, /voice_send_uncertain/);
  assert.match(worker, /return await sendLiveText\(db,job,meta,model,result,generated,routeMetadata,voiceMeta\)/);
});

test("transporte: mensagem de voz leva voice:true só quando pedido", async () => {
  const { sendMediaViaMeta } = await import("../supabase/functions/_shared/whatsapp-meta-transport-v1.mjs");
  const bodies = [];
  const fetchImpl = async (_url, init) => { bodies.push(JSON.parse(init.body)); return new Response(JSON.stringify({ messages: [{ id: "wamid.X" }] }), { status: 200 }); };
  const base = { accessToken: "t", phoneNumberId: "123456789", toE164: "+5565998150975", mediaType: "audio", mediaId: "abc123", graphVersion: "v23.0", fetchImpl };
  await sendMediaViaMeta({ ...base, voice: true });
  await sendMediaViaMeta(base);
  assert.equal(bodies[0].audio.voice, true);
  assert.equal(bodies[1].audio.voice, undefined);
});

import { MALE_VOICES, synthesizeSample, VOICE_SAMPLE_TEXT } from "../supabase/functions/_shared/ana-voice-v1.mjs";
test("Admin: cinco vozes masculinas e exemplo em mp3 (toca em qualquer navegador)", async () => {
  assert.deepEqual(MALE_VOICES.map((voice) => voice.key), ["cedar", "ash", "echo", "verse", "ballad"]);
  let body;
  const fetchFn = async (_url, init) => { body = JSON.parse(init.body); return new Response(JSON.stringify({ choices: [{ message: { audio: { data: "QUJD" } } }] }), { status: 200 }); };
  const result = await synthesizeSample({ apiKey: "k", voice: "ash", fetchFn });
  assert.deepEqual([result.ok, result.voice, result.audio_base64], [true, "ash", "QUJD"]);
  assert.equal(body.audio.format, "mp3");
  assert.equal(body.audio.voice, "ash");
  assert.match(body.messages[0].content, new RegExp(VOICE_SAMPLE_TEXT.slice(0, 20)));
  assert.equal((await synthesizeSample({ apiKey: "", voice: "ash" })).error, "missing_openai_api_key");
});

test("instrução de fala pede atendente brasileiro de verdade, sem tom de locutor", () => {
  assert.match(narrationInput("Oi"), /atendente brasileiro de verdade/);
  assert.match(narrationInput("Oi"), /sem voz de locutor/);
});
