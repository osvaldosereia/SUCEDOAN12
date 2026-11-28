# Plano: login individual no Admin

Atualizado em 28/11/2026.

## Andamento

Decisões do dono: **uma única pessoa (Osvaldo, papel `owner`, acesso total)**, sem verificação em duas etapas, sem convite por e-mail e com a senha definida por ele.

| Etapa | Situação |
|---|---|
| 0. Uma só conferência | Feita e publicada: `_shared/admin-access-v1.ts` substituiu 7 cópias em 10 funções. |
| 1. Aceitar login individual | Feita e publicada. As 3 funções que já aceitavam o token (`admin-whatsapp-templates-v1`, `product-image-openai-v1`, `admin-marketing-campaign-report-v1`) não precisaram mudar. |
| 2. Limite de tentativas | Feita e publicada: 10 erros do código em 15 minutos bloqueiam a origem. Tabela `admin_auth_failures_v1`, com limpeza diária. |
| 3. Tela de login | Pronta neste pull request. **Só vale depois do merge na `main`**, porque o site publica a partir dela. |
| 4. Papéis e auditoria | Papéis `owner` e `viewer` já são respeitados pela conferência. Registro de quem fez cada ação continua pendente. |
| 5. Desligar o código | **Feita em 28/11/2026.** O segredo `DONA_ADMIN_CODE` foi removido do Supabase depois que o dono entrou pelo login individual e as principais seções responderam normalmente. Para reativar em emergência, recrie o segredo `DONA_ADMIN_CODE` (13 a 128 caracteres) em Edge Functions, Secrets. O link "Entrar com código de acesso" ainda aparece na tela e leva a um aviso de acesso não configurado; sai na próxima limpeza de código. |

### Definir ou trocar a senha do Osvaldo

O usuário `junior.sereia@hotmail.com` já existe e já tem senha. Se não lembrar dela, defina uma nova no **SQL Editor** do painel do Supabase (a senha nunca passa pelo chat). Troque `NOVA_SENHA_AQUI` por uma senha de **12 ou mais caracteres**:

```sql
update auth.users
set encrypted_password = extensions.crypt('NOVA_SENHA_AQUI', extensions.gen_salt('bf')),
    updated_at = now()
where email = 'junior.sereia@hotmail.com';
```

Depois de rodar, apague essa consulta do histórico do SQL Editor, para a senha não ficar salva ali.

## Desenho original (28/11/2026)

## Como é hoje

- O Admin tem **um único código** (`DONA_ADMIN_CODE`), digitado na tela de entrada. Com "manter acesso", o navegador guarda o código em texto puro por até 30 dias.
- O navegador envia o código no cabeçalho `x-admin-code` em **31 pontos** de 18 arquivos de `site/admin/`.
- **14 Edge Functions** conferem o código: `site-admin-v1`, `admin-products-live-v1`, `delivery-ops-v1`, `site-card-admin-v1`, `site-maintenance-v1`, `site-order-message-admin-v1`, `site-order-separation-message-admin-v1`, `site-product-taxonomy-v1`, `product-image-openai-v1`, `instagram-automation-manager-v1`, `daily-offer-status-images-v1`, `admin-whatsapp-templates-v1`, `admin-marketing-campaign-report-v1` e `whatsapp-papoai-guard-v1`.
- A conferência existe em **7 cópias** (uma em `_shared/admin-code-v1.ts` e seis locais), então corrigir uma falha exige mexer em todas.
- Não há limite de tentativas: quem souber o endereço pode testar códigos sem bloqueio.
- Não dá para saber quem fez cada ação. A tabela `admin_audit_logs` existe (60 linhas, última em 28/11) mas só registra algumas ações de clientes.

## Já existe no banco

- `admin_users` (usuário, papel, ativo, nome, e-mail, último acesso), com um dono cadastrado.
- Funções SQL de atendimento que já conferem login e papel (`ops2_admin_attendance_customer_access_v1`).
- `admin_audit_logs` (administrador, ação, entidade, detalhes).
- Cadastro público de contas já está fechado, então só entra quem você criar.

## Etapas

Cada etapa pode ser publicada sozinha e o código atual continua funcionando até a última.

| Etapa | O que muda | Risco | Desfazer |
|---|---|---|---|
| 0. Uma só conferência | Cria `_shared/admin-auth-v2.ts` com `authenticateAdmin(req)` e troca as 7 cópias por ela. Comportamento igual ao de hoje. Testes cobrem os dois caminhos. | Baixo | Reverter o commit |
| 1. Aceitar login individual | O helper passa a aceitar também o token do usuário (`Authorization: Bearer`). Valida o token no Supabase Auth e exige linha ativa em `admin_users`. O código antigo segue valendo. | Baixo | Reverter o commit |
| 2. Limite de tentativas | Bloqueia o código antigo após 10 erros em 15 minutos por origem, com tabela `admin_auth_failures_v1` e resposta 429. | Baixo | Remover a tabela e o teste |
| 3. Tela de login | `admin-auth.js` ganha e-mail e senha, renova a sessão sozinho e envia o token pelos 31 pontos por uma única função (`DonaAdminAuth.headers()`). O campo do código antigo fica escondido atrás de um link. | Médio | Voltar o arquivo; o código antigo continua |
| 4. Papéis e auditoria | `owner` faz tudo, `operator` opera pedidos, entregas e produtos, `viewer` só lê. Cada gravação registra quem fez em `admin_audit_logs`. | Médio | Desligar a verificação de papel por uma chave |
| 5. Desligar o código | Remove `DONA_ADMIN_CODE`, o caminho antigo e o link da tela. | Médio | Recriar o segredo e reverter |

## Decisões que preciso de você

1. **Quem vai ter acesso ao Admin e com qual papel?** Se só você usa, começo apenas com o seu usuário e adiciono os outros depois.
2. **Verificação em duas etapas (app autenticador) para o dono?** Recomendo ativar.
3. **Posso criar os usuários pelo painel do Supabase com e-mail de convite**, ou você prefere definir as senhas? O convite exige e-mail da Dona Antônia funcionando.

## Pontos de atenção

- O portal do entregador e os endereços públicos (loja, acompanhamento de pedido) **não** mudam.
- Os agendadores (Instagram, ofertas do dia) autenticam por outros meios e não dependem do código.
- Enquanto a etapa 5 não for feita, quem tiver o código antigo continua entrando; por isso as etapas 2 e 5 importam.
