# Alerta de pedidos recusados

## Quando o aviso chega
- A cada 5 minutos o sistema confere as recusas dos últimos 15 minutos.
- Avisa com **3 ou mais recusas de pelo menos 2 clientes diferentes**, ou **6 ou mais de uma pessoa só**.
- **Só entre 7h e 22h** (horário de Cuiabá), todos os dias da semana. De madrugada não avisa.
- No máximo **1 aviso por hora**, mesmo que as recusas continuem.
- O aviso vai para o 65 98449-1018 (conversa "Atendimento 0975") e diz o motivo mais comum.

## O que conta como recusa
Estoque ou cesta indisponível, data de entrega indisponível, problema de endereço ou pagamento, excesso de tentativas, cesta mal configurada e erros do próprio site. **Não conta** erro de digitação do cliente (nome, telefone ou endereço em branco) nem a troca normal de preço durante a compra.

## Privacidade
Só o motivo e um código curto e irreversível do cliente (feito com chave secreta do servidor) são guardados, por 30 dias. Nunca o telefone, o nome ou o endereço.

## O que fazer ao receber um aviso
1. **Veja o motivo** na mensagem e siga a linha correspondente abaixo.
2. **Tente fazer um pedido pelo site** como cliente, para confirmar se o problema é real.
3. **Abra o Admin e confira os pedidos novos**: se entraram pedidos nos últimos minutos, o site está funcionando e o problema é pontual.
4. Se os clientes estão desistindo, **atenda por WhatsApp**: o site já mostra o botão de enviar o pedido pelo WhatsApp depois de 3 tentativas que falham.

| Motivo no aviso | O que fazer |
|---|---|
| estoque insuficiente, produto ou cesta indisponível | Conferir no Admin o estoque dos itens da cesta e repor ou ajustar. Se não houver como repor, tirar a cesta do ar. |
| data de entrega indisponível | Conferir as datas de entrega e o horário de corte (11h) no Admin. |
| cesta mal configurada, composição inválida, cesta ainda não migrada | Abrir a cesta no editor de cestas do Admin e conferir se todos os itens têm produto e quantidade. |
| forma de pagamento inválida, confirmação do pedido (checkout) ou "erro ao enviar o pedido" | Provável erro do site. Faça um pedido de teste e avise quem cuida do sistema na hora, com o horário do aviso. |
| muitas tentativas seguidas | Pode ser um cliente insistindo ou um robô. Se continuar por mais de uma hora, avise quem cuida do sistema. |

## Desligar
Troque o segredo `ORDER_ALERT` para `off` (nada é publicado). Para trocar o número que recebe, `ORDER_ALERT_PHONE`.
