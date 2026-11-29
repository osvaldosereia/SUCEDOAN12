# Histórico e edição de pedidos no site público

Desenho de 29/11/2026. Nada disto está programado ainda.

## O que o dono pediu

1. Histórico de pedidos **bem simples, sem login e sem cadastro**.
2. O cliente pode **reabrir e editar** um pedido até ele ser **separado** no Admin.
3. Só abre a edição se **nenhum produto que ele adicionou mudou de valor**.
4. A edição abre o checkout com os produtos e **altera o mesmo pedido** em "Pedidos novos", **sem mudar o número**.

## O que já existe e vamos reaproveitar

- **Link secreto do pedido** (`/pedido/?c=…`): funciona como chave. Quem tem o link vê e age sobre aquele pedido. A chave fica guardada só como hash (`private.order_customer_actions_v1`).
- **Elegibilidade para mexer no pedido** (`ops3_order_addon_eligibility_v1`): já recusa quando o pedido saiu de "novo", foi confirmado, começou a sincronizar com o Bling ou entrou na separação (atribuição, itens ou conclusão). É exatamente a regra "até ser separado".
- **Adicionar itens a um pedido** (`order-customer-actions-v1`, ações `session`, `addon_session`, `confirm`): hoje só adiciona, e a janela é de **20 minutos** (`order_addon_runtime_v1.window_minutes = 20`, máximo de 5 operações).
- **Limite de tentativas** (`consume_public_rate_limit`) e **snapshot público** do pedido (`order_public_snapshots_v1`).

## Desenho

### 1. Lista no aparelho (sem login)

- Ao concluir um pedido, o navegador guarda `{ número, chave do link, data, total }` em `localStorage` (últimos 10).
- Nada de nome, telefone ou endereço fica no aparelho. Esses dados são buscados do servidor com a chave.
- Tela "Meus pedidos" (botão simples no menu): lista os pedidos com situação ("recebido", "em separação", "a caminho", "entregue") e, quando possível, o botão **Editar pedido**.
- Quem trocar de aparelho ou limpar o navegador perde a lista, mas o link recebido por WhatsApp continua abrindo.

### 2. Quando a edição abre

Servidor decide, o navegador só pergunta. Nova função `order_edit_eligibility`, que reaproveita a regra existente e acrescenta:

- Pedido ainda em "novo" (`storefront_received`), não confirmado, sem Bling, sem separação.
- **Janela:** hoje 20 minutos. Para "até ser separado" é preciso ampliar ou remover o limite de tempo **só para edição** (decisão do dono: sugestão de manter sem limite de tempo enquanto a regra acima for verdadeira).
- Preço: para cada item **adicionado pelo cliente** (extras e itens da cesta), o preço de hoje tem de ser igual ao preço gravado no pedido, e o produto precisa continuar ativo, com estoque e dentro da validade. Qualquer diferença bloqueia a edição.
- Se bloquear: mensagem simples ("Alguns valores mudaram desde o seu pedido. Para não cobrar diferente do combinado, fale com a loja pelo WhatsApp") com o link do WhatsApp.

### 3. Como a edição grava

Nova função de banco `order_customer_edit_v1`, só para `service_role`, chamada pelo servidor:

1. Trava a linha do pedido (`for update`) e **repete a elegibilidade dentro da transação** (impede corrida com a separação).
2. Recalcula itens, total, frete e pagamento pelas mesmas regras do checkout (não confia no navegador).
3. Troca os itens do pedido, ajusta reservas de estoque (libera as antigas, reserva as novas) e atualiza o total.
4. **Mantém `order_number`, `id` e `created_at`.** Nada de pedido novo.
5. Grava histórico em tabela nova `order_edit_history_v1`: pedido, quando, itens e total **antes** e **depois**, origem (cliente).
6. Marca o pedido como "editado pelo cliente" (campo no snapshot/etiqueta) para aparecer em destaque no Admin e atualiza o snapshot público.

### 4. Admin

- Selo "Editado pelo cliente" no cartão do pedido em Pedidos novos, com data e hora.
- Botão "Ver o que mudou" mostrando antes e depois.

### 5. Mensagens já enviadas

- A mensagem de WhatsApp de "pedido recebido" já foi enviada com o total antigo. Depois da edição, enviar nova mensagem de utilidade com o total atualizado (modelo novo) ou deixar o link do pedido, que sempre mostra o valor atual. Decisão pendente do dono.
- Como a edição só abre antes do Bling, nada precisa ser corrigido lá.

## Riscos e como tratar

| Risco | Tratamento |
|---|---|
| Edição ao mesmo tempo que a separação | Trava da linha e checagem repetida na transação; a separação passa a bloquear a edição |
| Alguém adivinhar a chave | Chave longa, só o hash no banco, limite de tentativas |
| Estoque | Liberar e reservar na mesma transação; se faltar, falha tudo e o pedido original fica intacto |
| Preço mudou | Edição bloqueada com explicação e caminho para o WhatsApp |
| Mesmo pedido aberto em dois aparelhos | Versão do pedido: a segunda gravação com versão antiga é recusada com aviso para recarregar |
| Dados pessoais no aparelho | Só número, chave e total ficam no navegador |

## Ordem de implementação (PRs pequenos)

1. Lista "Meus pedidos" no aparelho + tela somente leitura (sem risco para pedidos).
2. Função de elegibilidade de edição no banco + testes em transação desfeita.
3. Função de edição + histórico + testes de corrida, estoque e preço.
4. Checkout em modo edição (abre com os itens, botão "Salvar alterações").
5. Selo e histórico no Admin.

## Decisões que preciso do dono

1. A edição deve valer **sem limite de tempo** enquanto o pedido não for separado? (Hoje o adicionar itens vale 20 minutos.)
2. Ao salvar uma edição, enviar uma **nova mensagem de WhatsApp** com o total atualizado?


## Achado de 29/11/2026 (por que a edição ainda não foi programada)

- A criação do pedido (`create_vitrine_cart_order_v3_base`) tem cerca de 29 mil caracteres: calcula preços, cestas, extras, estoque e reservas. A edição precisa repetir exatamente essa regra para o mesmo pedido, trocando itens e reservas sem mudar o número. Duplicar essa lógica seria arriscado; o certo é dar a essa função um modo "refazer o pedido existente".
- Hoje não há ambiente de teste separado: tudo roda na produção. Por isso a edição deve ser feita em etapas, cada uma testada em transação desfeita, e só então ligada ao site.
- Já estão prontas as etapas 1 (lista "Meus pedidos" no aparelho) e a regra de elegibilidade (`ops3_order_addon_eligibility_v1`, hoje com janela de 20 minutos). Falta: a função de refazer o pedido, o histórico antes/depois, o checkout em modo edição e o selo no Admin.
- Regras adotadas conforme o pedido do dono: a edição vale **até o pedido ser separado** (sem limite de minutos) e **não envia** nova mensagem de WhatsApp (o link do pedido sempre mostra o valor atual). Se o dono quiser a mensagem, é um acréscimo.
