// Chaves de liberação da ANA. O Admin grava 'on' ou 'off' na tabela; sem linha vale o segredo do Supabase.
export const ANA_SWITCHES = [
  { key: 'ANA_BUTTONS', label: 'Botões', help: 'Menu, botão "Abrir catálogo" e botões das respostas.' },
  { key: 'ANA_PHOTOS', label: 'Fotos das cestas', help: 'A Ana envia as fotos das cestas quando o cliente pede.' },
  { key: 'ANA_VOICE', label: 'Resposta em áudio', help: 'Responde em áudio a quem mandou áudio.' },
  { key: 'ANA_FOLLOWUP', label: 'Lembrete ao cliente', help: 'Mensagem de acompanhamento para quem parou de responder.' },
  { key: 'ANA_ORDERS', label: 'Pedido pelo chat', help: 'Monta o rascunho do pedido e o resumo na conversa.' },
  { key: 'ANA_PIX_RECEIPT', label: 'Comprovante de Pix', help: 'Lê o comprovante que o cliente envia e avisa valor e pagador na conversa (só a equipe vê).' },
];
const KEYS = new Set(ANA_SWITCHES.map((item) => item.key));
export const isSwitchKey = (key) => KEYS.has(String(key));

// override: 'on' | 'off' | undefined (linha do banco); envMode: texto do segredo.
export function effectiveSwitchMode(override, envMode) {
  if (override === 'on' || override === 'off') return override;
  const mode = String(envMode ?? '').trim().toLowerCase();
  return mode === 'on' || mode === 'test' ? mode : 'off';
}
