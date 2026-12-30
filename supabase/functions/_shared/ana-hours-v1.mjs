// Horário do atendimento humano (horário de Cuiabá): segunda a sexta, das 8h às 18h; sábado, das 8h às 12h;
// domingo e feriados fechado.
// Fora desse horário a ANA continua atendendo, mas avisa quando precisa passar para a equipe.

export const HUMAN_OPEN_HOUR = 8;
export const HUMAN_CLOSE_HOUR = 18;
export const HUMAN_SATURDAY_CLOSE_HOUR = 12;
export const HUMAN_HOURS_TEXT = 'de segunda a sexta, das 8h às 18h, e aos sábados, das 8h às 12h';
export const AFTER_HOURS_NOTICE_WINDOW_HOURS = 10;
// Pergunta de preço ou estoque: a ANA não confirma esses dados, mas o catálogo sempre mostra o valor atualizado.
export const AFTER_HOURS_PRICE_MESSAGE = 'Os valores e a disponibilidade mudam, e o catálogo mostra tudo atualizado: www.donaantonia.com.br 😊 Se preferir falar com a equipe, ela responde ' + HUMAN_HOURS_TEXT + '.';
export const PRICE_HANDOFF_REASON = 'dynamic_data_requires_confirmation';
export const AFTER_HOURS_MESSAGE = 'Recebi sua mensagem! 😊 O atendimento humano funciona ' + HUMAN_HOURS_TEXT + '. Uma pessoa da equipe responde assim que abrir.';

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function cuiabaClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Cuiaba', weekday: 'short', hour: '2-digit', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const pick = (type) => parts.find((part) => part.type === type)?.value;
  const weekday = WEEKDAYS[pick('weekday')];
  const hour = Number(pick('hour')) % 24;
  return { weekday, hour, year: Number(pick('year')), month: Number(pick('month')), day: Number(pick('day')) };
}

// Feriados nacionais, os que dependem da Páscoa (Carnaval, Sexta-feira Santa, Corpus Christi) e o aniversário de Cuiabá.
function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(year, month - 1, day);
}
// Dias avulsos em que a loja não abre (AAAA-MM-DD). Manter igual a CLOSED_DATES em storefront-v2/index.ts.
export const CLOSED_DATES = ['2027-01-02'];
export function isBusinessHoliday(year, month, day) {
  const fixed = ['01-01', '04-08', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-08', '12-25'];
  const key = String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
  if (fixed.includes(key) || CLOSED_DATES.includes(year + '-' + key)) return true;
  const easter = easterSunday(year), date = Date.UTC(year, month - 1, day), dayMs = 86400000;
  return [-48, -47, -2, 60].some((offset) => easter + offset * dayMs === date);
}

export function isHumanTeamOpen(now = new Date()) {
  const { weekday, hour, year, month, day } = cuiabaClock(now);
  if (!Number.isInteger(weekday) || !Number.isFinite(hour)) return true; // na dúvida, não manda aviso
  if (weekday === 0) return false;
  if (Number.isFinite(year) && isBusinessHoliday(year, month, day)) return false;
  const close = weekday === 6 ? HUMAN_SATURDAY_CLOSE_HOUR : HUMAN_CLOSE_HOUR;
  return hour >= HUMAN_OPEN_HOUR && hour < close;
}

export function afterHoursMessageFor(reason) {
  return reason === PRICE_HANDOFF_REASON ? AFTER_HOURS_PRICE_MESSAGE : AFTER_HOURS_MESSAGE;
}
