# ANA: acompanhamento de quem abriu o site e não pediu

## Como funciona
1. A ANA manda o link personalizado do catálogo (`/catalogo_NNNN`, vale 2 horas). Quando o cliente abre o link, o site marca a visita (`storefront_identity_tokens.redeemed_at`).
2. A cada 10 minutos o banco chama a função `ana-followup-v1`. Ela só age se:
   - passaram 90 minutos desde a visita (e menos de 20 h);
   - o cliente **não fez pedido** depois do link (mesmo cliente ou mesmo telefone);
   - o cliente **não escreveu** depois de abrir o site;
   - a conversa está **com a ANA** (sem humano);
   - o cliente escreveu nas últimas 23 h (janela de 24 h da Meta);
   - é segunda a sábado, das 8h às 18h (Cuiabá);
   - não houve outro acompanhamento nessa conversa nos últimos 3 dias.
3. Manda **uma única** mensagem por visita: "Teve alguma dificuldade ou vai fazer o pedido mais tarde?". Se o cliente responder, a ANA atende normalmente.

## Chaves (segredos do Supabase)
- `ANA_FOLLOWUP`: `off` (padrão), `test` (só números de `ANA_FOLLOWUP_TEST_NUMBERS`, separados por vírgula) ou `on`.
- `ANA_FOLLOWUP_KEY`: chave interna do agendamento (também no cofre do banco como `ana_followup_key_v1`).

## Pré-requisito
O acompanhamento só enxerga quem abriu o **link personalizado**. No Admin da ANA, o comportamento da primeira saudação precisa estar em "link personalizado" (`first_greeting_link_mode: personalized`). Com o link comum, não há como saber quem visitou.

## Registro
Tabela `ana_followups_v1` (uma linha por visita; status `sent` ou `failed`; apagada após 60 dias).
