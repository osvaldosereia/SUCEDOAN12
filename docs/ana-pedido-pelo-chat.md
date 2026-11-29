# ANA: pedido completo pelo WhatsApp (Etapa 2)

Objetivo: o cliente que não quer usar o site faz o pedido inteiro conversando com a ANA, e o pedido entra no sistema **igual** a um pedido do site (mesmo número, mesmas regras de preço, estoque, mínimo e entrega).

## O que já existe e vamos reaproveitar
- `storefront-v2` → `basket_mold_quote` (preço e composição padrão da cesta), `delivery_options` (datas e horário de corte), `submit_order` (cria o pedido, confere total esperado, estoque, mínimo de R$ 75, limite de tentativas).
- Catálogo das cestas com preço e disponibilidade (`home_catalog_cards`), já usado pela ANA para responder valores.
- Endereços e cadastro do cliente (`customer_addresses`, busca por telefone) e link público do pedido (`ops2_order_public_link_v1`).
- Recebimento de respostas de botão e lista: o webhook já guarda o título e o código do botão escolhido (`metadata.interactive`). Falta aceitar essas mensagens na fila da ANA e **enviar** botões e listas (hoje o envio só tem texto, mídia e modelos).

## Escopo da primeira versão
- 1 ou mais **cestas** (quantidade 1 a 5) na **composição padrão do site**.
- Entrega nas datas oferecidas pelo site, só Cuiabá e Várzea Grande, **sem taxa**.
- Pagamento: as mesmas formas do site (na entrega).
- Cliente conhecido: usa o endereço do cadastro. Cliente novo: nome, CEP (preenche rua e bairro), número e complemento.
- **Sem CPF.**
- Fora da primeira versão: produtos avulsos/extras, trocar itens da cesta, cupom. Para isso a ANA manda o link do site (ou passa para a equipe).

## Fluxo (conduzido por botões e listas; a IA só entende texto livre)
1. "Quero fazer um pedido" → lista com as cestas (nome + preço do catálogo) + "Comparar cestas". Cesta sem disponibilidade não aparece.
   - Ao tocar numa cesta, a ANA mostra **tudo o que vem nela** (lista de produtos como no site) e pergunta: "Quero esta cesta", "Ver outra cesta" ou "Falar com atendente". Dá para ver várias antes de escolher.
   - "Comparar cestas" mostra, lado a lado, preço e quantidade de produtos de cada cesta.
2. Quantidade (botões 1, 2, 3 ou "outra").
3. Data de entrega (lista com as datas do site; passou das 11h, a primeira é no dia seguinte).
4. Endereço: botão "Entregar em <rua, nº>" ou "Outro endereço" (pede CEP, número e complemento).
5. Forma de pagamento (lista).
6. **Resumo** escrito pelo sistema: cestas, total, data, endereço, pagamento → botões **Confirmar pedido**, **Alterar**, **Falar com atendente**.
7. Ao confirmar: o pedido é criado **pelo mesmo caminho do site** (entra no Admin para separação, igual a um pedido do site, marcado com a campanha `ana_chat`). A ANA responde: "Pedido confirmado! Seu pedido é o DCxx. Já enviei para separação e em breve um atendente entrará em contato", com o link do pedido.

## Regras de segurança (inegociáveis)
- **O preço nunca vem da IA nem do cliente.** O servidor cota (`basket_mold_quote`) e envia `expected_total_cents`; se o total mudar, o cliente vê o novo total e confirma de novo.
- **Só botão confirma.** Texto como "sim" ou "pode mandar" não cria pedido. O botão carrega um código ligado ao rascunho e ao total, vale 30 minutos e funciona uma vez.
- **Uma confirmação = um pedido** (rascunho com chave única; clicar duas vezes não duplica).
- Rascunho próprio (`ana_order_drafts_v1`): estado, itens, total cotado, expiração em 2 horas, auditoria de cada passo.
- Qualquer erro (estoque, mínimo, data indisponível, falha do sistema) → mensagem clara e botão **Falar com atendente**; nunca fica sem resposta e nunca cria pedido pela metade.
- Respeita o que já existe: limite de tentativas, mínimo, estoque e cancelamentos. Pedido criado pela ANA aparece no Admin com origem "WhatsApp (ANA)".
- Começa **desligado** (`ANA_ORDERS=off`) → só números de teste (`test`) → todos (`on`). Chave de emergência a qualquer momento.
- Conversa com humano assumindo continua tendo prioridade: a ANA para.

## Etapas de construção (cada uma entra em produção desligada)
1. **E2.1 Botões e listas**: receber a resposta do cliente (botão/lista) no webhook e enviar botões/lista pela ANA. Sem criar pedido.
2. **E2.2 Rascunho e cotação**: máquina de estados (cesta → quantidade → data → endereço → pagamento → resumo), tudo cotado pelo servidor. Sem criar pedido.
3. **E2.3 Confirmar e criar o pedido** (só números de teste): chama `submit_order` do site com os dados do rascunho. Uma confirmação = um pedido (o rascunho é "reivindicado" de forma atômica). Resposta duvidosa do site (timeout) **não é repetida**: a equipe confere. Valor mudou → mostra o novo total e pede nova confirmação. Cesta/data indisponível → volta ao passo certo.
4. **E2.4 Repetir o último pedido** para cliente que já comprou ("Quer repetir o pedido DC04?").
5. **E2.5 Liberação gradual** (teste → parte dos clientes → todos), com o Admin mostrando pedidos feitos pela ANA.

## Decisões que preciso do dono (com a recomendação)
1. **Composição**: usar sempre a composição padrão que o site mostra primeiro? *Recomendado: sim.*
2. **Produtos avulsos e extras** ficam fora da primeira versão (ANA manda o link)? *Recomendado: sim.*
3. **Pedidos fora do horário** (noite/domingo): a ANA aceita normalmente e a entrega cai na próxima data útil oferecida pelo site? *Recomendado: sim.*
4. **Pagamento**: só as formas que o site já oferece, pagas na entrega? *Recomendado: sim.*
5. **Cliente novo sem cadastro** pode pedir informando nome e endereço (igual ao site)? *Recomendado: sim.*
