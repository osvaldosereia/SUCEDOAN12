// Quem pode usar a mesa de entregas (aba Entregas).
//
//  1. Dono e equipe do Admin: login individual do Admin (regra em admin-access-core-v1.mjs).
//  2. Entregador: login próprio (e-mail e senha), cadastrado em `delivery_desk_users_v1`.
//     Esse login NÃO é do Admin: só a mesa de entregas o aceita, todas as outras funções do Admin o recusam.
//
// A lógica fica separada das chamadas ao Supabase (`deps`) para ser testada sem rede.

// Nome que fica registrado em "quem entregou" quando o cadastro não traz nome.
export const DESK_DEFAULT_NAME = 'Entregador';

// token: o `Authorization: Bearer` do login. deps.getUser(token) → { id } | null; deps.getDeskUser(userId) → { is_active, display_name } | null.
// Respostas: valid (com nome), invalid (token ruim), forbidden (conta existe, mas não é de entregador ou foi desligada),
// unavailable (o banco não respondeu: o app mostra erro, sem derrubar o login de ninguém).
export async function evaluateDeskUser(token, deps) {
  const bearer = String(token || '').trim();
  if (!bearer) return { status: 'invalid' };
  let user;
  try {
    user = await deps.getUser(bearer);
  } catch (error) {
    deps.log?.('desk_access_user_lookup_failed', error);
    return { status: 'unavailable' };
  }
  if (!user || !user.id) return { status: 'invalid' };
  let row;
  try {
    row = await deps.getDeskUser(user.id);
  } catch (error) {
    deps.log?.('desk_access_row_lookup_failed', error);
    return { status: 'unavailable' };
  }
  if (!row || row.is_active !== true) return { status: 'forbidden' };
  const name = String(row.display_name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return { status: 'valid', kind: 'desk', userId: user.id, name: name || DESK_DEFAULT_NAME };
}
