# Publicação das Edge Functions

As funções do Supabase são publicadas pelo GitHub, a partir da `main`, depois que os testes passam. Ninguém precisa mais publicar à mão.

## Como funciona

1. Um commit na `main` que mude algo em `supabase/functions/` ou em `supabase/config.toml` dispara o workflow **Publicar Edge Functions**.
2. O job `test` roda `node --test`. Se algum teste falhar, nada é publicado.
3. O job `deploy` descobre quais funções mudaram. Uma mudança em `_shared/` publica todas as funções que usam aquele arquivo, direta ou indiretamente.
4. Cada função é publicada com o `verify_jwt` definido em `supabase/config.toml`.
5. No fim, o workflow consulta o Supabase e falha se alguma função não estiver ativa ou estiver com `verify_jwt` diferente do esperado.

Migrações do banco **não** são aplicadas por esse workflow. O histórico de migrações do Supabase (1.355) é bem maior que o do repositório (77), então elas continuam sendo aplicadas com cuidado, uma a uma.

## Configuração única (precisa do dono do repositório)

1. Gere um token em https://supabase.com/dashboard/account/tokens (nome sugerido: `github-deploy`).
2. No GitHub: **Settings → Secrets and variables → Actions → New repository secret**.
   Nome: `SUPABASE_ACCESS_TOKEN`. Valor: o token `sbp_...`.
3. Opcional, recomendado: em **Settings → Environments → production**, marque **Required reviewers** e adicione você. Assim cada publicação espera a sua aprovação.

Sem o segredo, o workflow termina com um aviso e não publica nada.

## Publicar uma função manualmente

**Actions → Publicar Edge Functions → Run workflow**, informando os nomes separados por espaço. Deixando vazio, publica as funções alteradas no último push.

## Regras para o código

- Toda pasta nova em `supabase/functions/` precisa de uma entrada em `supabase/config.toml` com `verify_jwt`. Um teste falha se faltar. Webhooks (Meta, Bling) e endpoints públicos usam `verify_jwt = false`.
- Funções arquivadas ficam em `supabase/functions-archive/` e nunca são publicadas. Para reativar, mova a pasta para `supabase/functions/`, adicione a entrada no `config.toml` e rode os testes.
- Funções que estão em produção mas só têm código em `supabase/functions-archive/` não são atualizadas por este workflow.
