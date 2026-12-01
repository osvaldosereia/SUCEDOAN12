# App do entregador

Página leve para celular em `/site/entregador/`, usada pelo entregador durante a rota. Substitui o redirecionamento para o Admin criado em 06/11/2026.

## Acesso

1. No Admin, **Entregas → Entregadores**, cadastre o WhatsApp do entregador.
2. Toque em **Link do app** e depois em **Enviar no WhatsApp**. O link vale 30 dias no celular em que for aberto; gerar outro encerra o anterior.
3. **Encerrar acesso** revoga o link na hora.

O token vai no `#` do link (não chega a servidores intermediários), é guardado no aparelho e enviado só no cabeçalho `Authorization`.

## O que o entregador faz

- Vê o resumo do dia: a entregar, entregues, ocorrências e quanto falta receber.
- Antes de sair, revisa a ordem das paradas e toca em **Iniciar rota** (equivale ao despacho da rota no Admin; só funciona no dia da entrega).
- Na parada em destaque: Maps, Waze, ligar, WhatsApp, aviso "estou a caminho" com previsão, referência e foto da fachada.
- Pode atender as paradas abertas em qualquer ordem (**Ir para esta**).
- **Entreguei**: forma de pagamento (pula se já foi pago), quem recebeu e foto opcional.
- **Ocorrência**: motivo (cliente ausente, endereço não encontrado, outro dia, sem pagamento, recusou, veículo/rota, outro), observação e foto opcional. A parada vira "não entregue" e abre o caso de devolução para a loja decidir.
- **Salvar local e foto da frente da casa**: GPS em frente ao endereço e foto da fachada, ligados ao cadastro do cliente.

## Fotos leves

As fotos são reduzidas no próprio celular (`driver-photo.mjs`) antes do envio: lado maior com até 1280 px e JPEG com qualidade decrescente até ficar abaixo de ~300 KB. O servidor continua recusando arquivos acima de 5 MB.

Fotos de fachada ficam em `delivery-proof-v1/customer-addresses/…`; fotos de entrega e ocorrência em `delivery-proof-v1/delivery-proofs/<pedido>/<parada>/…`, registradas em `ops_delivery_stops.proof_metadata`.

## Servidor (`delivery-ops-v1`)

Ações do entregador: `driver_session`, `driver_start_run`, `driver_reorder`, `driver_next_notice`, `driver_complete`, `driver_fail`, `driver_upload_proof_photo`, `driver_save_location`, `driver_select_saved_location`, `driver_upload_address_photo`. Ações do Admin novas: `revoke_driver_access` (a `issue_driver_access` já existia). Nenhuma migração é necessária.
