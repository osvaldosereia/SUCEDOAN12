# Entregas (sem app e sem link de entregador)

Os entregadores usam a página **/site/admin/entregas.html** (o endereço antigo /site/entregador/ só mostra um aviso e leva para lá).
A divisão das entregas entre entregadores é feita à mão, com os pedidos impressos. O sistema não separa por entregador.

## O que o entregador faz
- **Sem entrar:** na tela de entrada há o campo "Ver um pedido sem entrar". Digitando o código do pedido aparece o cartão só para ver (endereço, valor, produtos, Maps). Não aparece telefone e não há nenhum botão de ação. Servidor: ação `desk_public_find` (só pelo código, no máximo 20 consultas por minuto por aparelho).
- **Entrando (e-mail e senha):** a mesma busca, com todas as ações (confirmar entrega, não entregue, entregar amanhã, avisar próxima entrega, foto da casa, dicas, atualizar o localizador pelo GPS no celular).
- Quem tem conta de dono e entra em /site/admin/ vê o Admin completo; conta só de entregador é levada para a página de Entregas.

## Cadastrar um entregador
1. Criar o usuário (e-mail e senha) no Supabase Auth, com e-mail confirmado. A senha é definida pelo dono, nunca por chat.
2. Liberar na lista de entregadores:
```sql
insert into public.delivery_desk_users_v1 (user_id, display_name)
select id, 'Nome do entregador' from auth.users where email = 'email@exemplo.com';
```
3. Desligar: `update public.delivery_desk_users_v1 set is_active = false where user_id = '...';`

Entregadores ficam só nessa tabela (nunca em `admin_users`): a conta deles não abre nenhuma outra função do Admin.
O nome cadastrado aparece no topo e como "quem entregou".

## Parte antiga (sem uso)
As ações `driver_*`, links pessoais e tabelas `delivery_drivers_v1` / `delivery_driver_access_v1` continuam no servidor, sem nenhuma tela. Os links antigos foram encerrados pela migração `20261204140000_delivery_desk_users_v1`.
