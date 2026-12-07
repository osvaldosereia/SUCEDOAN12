# Admin WhatsApp — Sucedoan

O app, as funções/migrations do Supabase e a documentação ficam nesta pasta `site2/` na raiz do repositório GitHub. A publicação desejada é um artefato estático em `/site2/` no GitHub Pages existente; veja a seção de publicação antes de alterar o site.

Painel interno da Dona Antônia para atendimento WhatsApp, cestas, produtos, clientes, pedidos e configurações de ANA/Meta/Supabase/Bling.

## Desenvolvimento local

Requisitos fixados para este checkout: Node.js 24.22.1 e pnpm 11.25.0.

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

Copie `.env.example` para `.env.local`. O backend selecionado é **Dona Antônia (original)**, Supabase `ssbesxgaijknwsjbsbcz`; o arquivo de exemplo já aponta para esse projeto. Nunca coloque service role, chave secreta ou token nesse arquivo. Sem a URL e a chave publicável, o login fica desabilitado. A consulta read-only mais recente encontrou um vínculo ativo `owner` em `admin_users`, associado a uma conta do Supabase Auth. A tabela mantém RLS sem policies de acesso direto ao navegador; o painel valida a sessão e encaminha operações pelo gateway, que verifica novamente o vínculo e o papel. Não foi feita tentativa de login nem redefinição de senha.

Abra `http://localhost:3000`. As telas administrativas não leem nem escrevem em serviços externos antes do login autorizado.

## Estado da liberação

O Admin greenfield está publicado no GitHub Pages em `https://donaantonia.com.br/site2/`; uma checagem somente leitura em 07/12/2026 recebeu HTTP 200 em `/site2/` e `/site2/login/`. Isso comprova a entrega dos arquivos, não uma sessão Auth ou uma jornada operacional de pedido.

O Supabase canônico `ssbesxgaijknwsjbsbcz` tem sete migrations greenfield e os gateways necessários aplicados/publicados. A leitura agregada mais recente encontrou cinco cestas ativas para WhatsApp, 130 posições: 125 prontas e cinco sem qualquer alternativa marcada como disponível no WhatsApp. Há dois registros ativos de conta WhatsApp com os campos básicos preenchidos, mas ainda não houve validação individual pela Graph API dos dois números esperados. Também não há bindings greenfield de Flow. O proprietário recusou criar staging; nenhuma alteração comercial será inferida desses números agregados.

O painel `/configuracoes/fluxos` cria rascunhos e mostra os erros de validação da Meta; não publica Flow nem envia mensagens. Ainda faltam a revisão comercial das cinco posições pendentes, a autenticação do operador, a validação dos dois WABAs e a homologação segura da jornada de pedido, webhook e Bling. Não confundir `pnpm typecheck`/build local com homologação operacional. A sequência de liberação está em `docs/planning/staging-cutover.md`.

## Verificações focadas

```powershell
pnpm lint
pnpm typecheck
pnpm build
pnpm supabase:start
```

O Supabase local usa Postgres 17 e mantém signup e seeds desligados até as policies de acesso e fixtures sintéticas serem definidas. No Windows, o script omite apenas os serviços auxiliares `logflare` e `vector`, que dependem de expor a API Docker local em TCP; os serviços de dados, Auth, Storage, Edge Functions e Studio continuam disponíveis. Pare a stack com `pnpm supabase:stop`.

## Documentação do projeto

- `docs/planning/pesquisa-e-plano.md` — produto, pesquisa e decisões de arquitetura.
- `docs/planning/caderno-tecnico.md` — contratos, integrações, fluxos e regras detalhadas.
- `docs/planning/plano-execucao.md` — sequência de implementação e gates.
- `docs/planning/implementation-ledger.md` — decisões e progresso desta branch.

As credenciais nunca são registradas em Git. Integrações reais ficam desligadas até os gates documentados serem concluídos.

# Publicação em `donaantonia.com.br/site2`

A publicação desejada é no GitHub Pages já usado pelo domínio, em `https://donaantonia.com.br/site2/`. Não há mudança de DNS nem serviço de hospedagem adicional planejados. O site atual e o Admin legado em `/site/admin/` devem permanecer intactos.

**A exportação estática do Admin já foi publicada.** GitHub Pages hospeda arquivos estáticos e não executa SSR, cookies de servidor nem Server Actions. A checagem pública de 07/12/2026 recebeu HTTP 200 para `/site2/login/` e `/site2/`; não houve tentativa de login nesta checagem. Enviar a pasta-fonte `site2` ou a pasta `.next` não publica uma aplicação funcional.

O artefato publicado é gerado pelo Next.js com exportação estática e `basePath=/site2`. As telas usam a sessão do navegador e as Edge Functions/RPCs autenticadas já existentes. A autorização efetiva depende dos gateways/RPCs protegidos no backend; o export não inclui o middleware Next. Nenhuma chave `service_role`, token Meta, token Bling ou outro secret pode entrar no bundle.

Para regenerar a exportação após alterações, defina `NEXT_OUTPUT_EXPORT=1` e `NEXT_PUBLIC_BASE_PATH=/site2` antes de executar `pnpm build`. A configuração em `next.config.ts` habilita `output: export`, `trailingSlash` e imagens sem otimizador remoto nesse modo. As rotas de detalhe de produtos, cestas, pedidos e vínculos Meta usam `?id=` e não geram páginas com IDs comerciais. O build registrado gerou 19 rotas; qualquer nova alteração precisa de nova exportação e publicação do conteúdo gerado, nunca do diretório `.next` ou da branch de desenvolvimento inteira.

Para atualizar a publicação, acrescente somente o conteúdo gerado para `site2/` à branch servida pelo GitHub Pages. Não mescle esta branch inteira sobre `main`: ela também contém código de desenvolvimento e diverge da branch do site. Consulte `docs/superpowers/plans/2026-10-28-github-pages-static-admin.md` antes de qualquer nova publicação.

## Desenvolvimento local

Para desenvolvimento, execute `pnpm dev` neste diretório. Os comandos usuais `pnpm build` e `pnpm start` continuam disponíveis para execução local com Node.js.
