# Revisão de segurança do banco e do login (28/11/2026)

Revisão do projeto `ssbesxgaijknwsjbsbcz`. A análise foi só de leitura. Depois dela foram aplicados, com autorização do dono, os itens 1, 2, 5 e 6 da tabela (cadastro público fechado, privilégios removidos, endereço do Auth e senha mínima), conforme a seção "Aplicado em 28/11/2026". Os demais seguem como proposta.

## Conclusão

Não encontrei acesso indevido possível hoje. As proteções que importam estão no lugar, mas há configurações abertas demais que vale fechar.

## O que está bem

- Todas as tabelas do schema `public` têm RLS ativado, e nenhuma política de leitura ou escrita é aberta (`using (true)`).
- `anon` e `authenticated` não têm `SELECT`, `INSERT`, `UPDATE` nem `DELETE` em nenhuma tabela. Os dados só saem pelas Edge Functions, que usam a chave de serviço.
- Existe um único administrador (`admin_users`, papel `owner`) e nenhum gatilho em `auth.users` que crie administradores automaticamente.
- As funções SQL de administração (`ops2_admin_*`, `ops2_ana_*`) exigem usuário logado **e** presença em `admin_users` por meio de `ops2_admin_attendance_customer_access_v1`. Quem apenas se cadastra recebe `admin_not_authorized`.
- Os 18 casos "sem verificação" que uma busca por texto aponta são, na prática, 16 que delegam a essa função auxiliar, mais 2 casos descritos abaixo.

## O que vale corrigir

| # | Achado | Risco | Correção |
|---|---|---|---|
| 1 | O cadastro público de contas está aberto (`disable_signup = false`, e-mail ativado). Qualquer pessoa pode criar uma conta e ficar "logada". Hoje isso não leva a dados, pelas proteções acima, mas amplia a superfície de ataque sem necessidade. O site não usa cadastro do Supabase Auth. | Médio | Desativar o cadastro em Authentication → Sign In / Providers → "Allow new users to sign up" |
| 2 | `anon` e `authenticated` têm `TRUNCATE`, `TRIGGER` e `REFERENCES` em 30 tabelas do `public`. A API REST não expõe `TRUNCATE`, mas o privilégio não deveria existir. | Baixo | Revogar (SQL abaixo) |
| 3 | `supabase_stock_pending_reservations_v1` (lê reservas de estoque) e `force_supabase_stock_authority_v1` (função de gatilho) podem ser executadas por `anon`. | Baixo | Revogar, depois de confirmar que nenhuma view ou função chamada por `anon` depende delas |
| 4 | 60 funções `SECURITY DEFINER` do `public` são executáveis por `authenticated` (aviso do linter). As conferidas verificam o administrador. As demais (função `admin_*` de cestas e catálogo) usam `auth.uid()` mas não foram revisadas uma a uma. | Médio | Revisar uma a uma; ver "Próximos passos" |
| 5 | Proteção contra senhas vazadas (HaveIBeenPwned) desligada e senha mínima de 6 caracteres. | Baixo | Ativar (depende do plano) e subir a senha mínima para 12 |
| 6 | `site_url` do Auth aponta para `http://localhost:3000`. E-mails de confirmação e recuperação de senha levariam a um endereço inválido. | Baixo | Trocar para `https://donaantonia.com.br` |
| 7 | O Admin usa um único código compartilhado, guardado no navegador por até 30 dias, sem identificar quem fez cada ação e sem limite de tentativas. | Alto | Login individual (Fase 3, abaixo) |

## Mudanças propostas (não aplicadas)

```sql
-- Item 2: privilégios que a aplicação nunca usa.
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke truncate, trigger, references on tables from anon, authenticated;

-- Item 3: só depois de confirmar as dependências.
-- revoke execute on function public.supabase_stock_pending_reservations_v1(uuid, uuid) from anon, authenticated, public;
-- revoke execute on function public.force_supabase_stock_authority_v1() from anon, authenticated, public;
```

## Próximos passos para o login do Admin

1. Criar o login individual com Supabase Auth (e-mail e senha) para cada pessoa, usando `admin_users` com os papéis `owner`, `staff` e `viewer`, que já existem.
2. Fazer as Edge Functions de administração aceitarem o token do usuário em vez do código compartilhado, conferindo o papel em `admin_users`.
3. Manter o código compartilhado funcionando durante a transição, com limite de tentativas, e removê-lo no fim.
4. Registrar quem fez cada ação sensível (preço, estoque, cliente).

## Aplicado em 28/11/2026

| Item | O que foi feito | Valor anterior (para desfazer) |
|---|---|---|
| 1 | Cadastro público de contas desativado (`disable_signup = true`) | `false` |
| 2 | `TRUNCATE`, `TRIGGER` e `REFERENCES` revogados de `anon` e `authenticated` (migração `20261128213650_revoke_unused_table_privileges_v1`) | 30 tabelas com os 3 privilégios |
| 5 | Senha mínima do Auth em 12 caracteres | 6 |
| 6 | `site_url` do Auth em `https://donaantonia.com.br` | `http://localhost:3000` |

Conferido depois: as configurações foram lidas de volta, a migração está registrada e a loja, o Admin e o WhatsApp seguem respondendo normalmente.


## Atualização de 29/11/2026

- `supabase_stock_pending_reservations_v1` e `force_supabase_stock_authority_v1` deixaram de ser executáveis por `anon`, `authenticated` e `public`. Só o servidor (`service_role`) executa. Antes, qualquer pessoa com a chave pública podia perguntar quanto estoque de um produto estava reservado. Dependências conferidas (views de estoque da loja e funções de reserva, todas executadas pelo servidor) e testadas com `service_role` antes e depois. Preços das cestas conferidos depois da mudança.
- Migração: `20261129042456_revoke_public_execute_stock_functions_v1.sql`.

- **58 funções do Admin** (`admin_*`, `ops2_admin_*`, `manual_pick_queue_*`, `whatsapp_order_*` e semelhantes), do tipo SECURITY DEFINER, deixaram de ser executáveis por usuários logados (`authenticated`). O alerta do Supabase "Signed-In Users Can Execute SECURITY DEFINER Function" passou de 58 achados para 0. Antes de aplicar: a única conta existente é a sua (cadastro público e login anônimo desligados), nenhuma tela atual do Admin chama essas funções direto, nenhuma Edge Function acessa o banco com o login do usuário, e as funções antigas que dependiam disso (`admin-whatsapp-ana-preview-v1` e parecidas, usadas só pelo build antigo em `/site2/`) tiveram zero chamadas na última semana. O servidor (`service_role`) continua executando todas. Migração: `20261129072436_revoke_authenticated_execute_admin_definer_functions_v1.sql`. Para desfazer uma função: `grant execute on function public.<nome>(<argumentos>) to authenticated;`.
- Sobra um aviso informativo (INFO) do Supabase: tabelas internas (`private.*`) com RLS ligado e sem política. É o desejado: ninguém acessa essas tabelas, só o servidor.
