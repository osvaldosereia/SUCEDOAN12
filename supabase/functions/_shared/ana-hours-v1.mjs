// Horário do atendimento humano: segunda a sábado, das 8h às 17h, horário de Cuiabá.
// Fora desse horário a ANA continua atendendo, mas avisa quando precisa passar para a equipe.

export const HUMAN_OPEN_HOUR = 8;
export const HUMAN_CLOSE_HOUR = 17;
export const AFTER_HOURS_NOTICE_WINDOW_HOURS = 10;
// Pergunta de preço ou estoque: a ANA não confirma esses dados, mas o catálogo sempre mostra o valor atualizado.
export const AFTER_HOURS_PRICE_MESSAGE = 'Os valores e a disponibilidade mudam, e o catálogo mostra tudo atualizado: www.donaantonia.com.br 😊 Se preferir falar com a equipe, ela responde de segunda a sábado, das 8h às 17h.';
export const PRICE_HANDOFF_REASON = 'dynamic_data_requires_confirmation';
export const AFTER_HOURS_MESSAGE = 'Recebi sua mensagem! 😊 O atendimento humano funciona de segunda a sábado, das 8h às 17h. Uma pessoa da equipe responde assim que abrir.';

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function cuiabaClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Cuiaba', weekday: 'short', hour: '2-digit', hour12: false }).formatToParts(now);
  const weekday = WEEKDAYS[parts.find((part) => part.type === 'weekday')?.value];
  const hour = Number(parts.find((part) => part.type === 'hour')?.value) % 24;
  return { weekday, hour };
}

export function isHumanTeamOpen(now = new Date()) {
  const { weekday, hour } = cuiabaClock(now);
  if (!Number.isInteger(weekday) || !Number.isFinite(hour)) return true; // na dúvida, não manda aviso
  if (weekday === 0) return false;
  return hour >= HUMAN_OPEN_HOUR && hour < HUMAN_CLOSE_HOUR;
}

export function afterHoursMessageFor(reason) {
  return reason === PRICE_HANDOFF_REASON ? AFTER_HOURS_PRICE_MESSAGE : AFTER_HOURS_MESSAGE;
}
