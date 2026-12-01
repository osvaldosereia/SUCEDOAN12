// Acompanhamento de quem abriu o catálogo pelo link da ANA e não fez pedido.
//
// Regras (aprovadas pelo dono): perguntar UMA vez, 90 minutos depois da visita, de segunda a sábado entre 8h e 18h
// (horário de Cuiabá), só dentro da janela de 24 h e só com a conversa na ANA. O banco decide quem é elegível
// (ops2_ana_followup_candidates_v1); aqui ficam a mensagem, o horário e a chave de liberação.

import { cuiabaClock, isBusinessHoliday } from './ana-hours-v1.mjs';
import { isTestNumber } from './ana-voice-v1.mjs';

export const FOLLOWUP_OPEN_HOUR = 8;
export const FOLLOWUP_CLOSE_HOUR = 18;
export const FOLLOWUP_MESSAGE = 'Oi! 😊 Vi que você deu uma olhada no nosso catálogo. Teve alguma dificuldade ou vai fazer o pedido mais tarde? Se precisar de ajuda, me conta por aqui que eu te ajudo.';

export function followupMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  return mode === 'on' || mode === 'test' ? mode : 'off';
}

export function followupAllowed({ mode, phone, testNumbers }) {
  const current = followupMode(mode);
  if (current === 'on') return true;
  if (current === 'test') return isTestNumber(phone, testNumbers);
  return false;
}

// Segunda a sábado, das 8h às 18h (Cuiabá). Domingo e feriados ficam de fora.
export function isFollowupWindow(now = new Date()) {
  const { weekday, hour, year, month, day } = cuiabaClock(now);
  if (!Number.isInteger(weekday) || !Number.isFinite(hour)) return false;
  if (weekday === 0) return false;
  if (Number.isFinite(year) && isBusinessHoliday(year, month, day)) return false;
  return hour >= FOLLOWUP_OPEN_HOUR && hour < FOLLOWUP_CLOSE_HOUR;
}

export function keysMatch(received, expected) {
  const a = String(received ?? '');
  const b = String(expected ?? '');
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}

// Só em ANA_FOLLOWUP=test: ANA_FOLLOWUP_IGNORE_HOURS=on ignora dia e horário, e ANA_FOLLOWUP_TEST_MINUTES (2 a 90) encurta a espera.
// Em 'on' (todos os clientes) as regras reais valem sempre: 90 minutos e seg a sáb, 8h às 18h.
export function followupRules({ mode, ignoreHours, testMinutes } = {}) {
  const testing = followupMode(mode) === 'test';
  const minutes = Number(testMinutes);
  return {
    ignoreWindow: testing && String(ignoreHours ?? '').trim().toLowerCase() === 'on',
    minMinutes: testing && Number.isFinite(minutes) ? Math.max(2, Math.min(90, Math.round(minutes))) : 90,
  };
}
