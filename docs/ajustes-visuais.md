# Ajustes de visual e usabilidade do site público

Lista de trabalho das rodadas de ajuste do site público (`/site/`), combinada com o dono da loja em 30/11/2026. Cada rodada pega o próximo item, analisa, ajusta, testa e publica.

## Princípio

Simplificar: menos é mais. Tirar textos desnecessários (as pessoas não leem). O público tem pouca familiaridade com sites, e muitos clientes são idosos. Por isso: letra de no mínimo 14 px, botões de no mínimo 44 a 48 px, botões que dizem o que fazem e nada de carrossel lateral.

## Lista

- [x] **a) Rótulo "Outras marcas de …" na cesta.** Nas 5 cestas, a maioria das posições mistura tipos de produto: café com chá e cápsulas, açúcar com geleias e leite condensado, óleo com azeite e molho para salada, sabão em barra com prendedores, bucha com chinelos. O botão passou a se chamar **Trocar ou adicionar**. A janela ficou sem textos de explicação, e "Tirar da cesta?" não cita mais o nome da posição (antes podia dizer "açúcar" para uma geleia). Feito em 30/11/2026.
- [x] **b) Monte sua Cesta** sem carrosséis. Produtos em lista (celular) ou grade (computador), no padrão dos cartões da cesta, com nome, preço e − e + legíveis. No celular, cada botão de categoria mostra só aquela lista: a página caiu de cerca de 10.600 px para cerca de 1.900 px. O resumo fixo ficou curto ("1 produto · R$ 1,89 · Faltam R$ 73,11 para o pedido mínimo · Finalizar pedido"). Corrigido também um defeito anterior: no celular, o resumo ficava 185 px para fora da tela. Feito em 30/11/2026.
- [x] **c) Produtos extras na cesta e Ofertas** sem carrosséis, no mesmo padrão (é o mesmo componente). Os produtos do Monte sua Cesta revisados dentro da cesta também seguem o padrão. Textos cortados: legenda e descrição das Ofertas e a nota "Seu pedido será registrado…". Feito em 30/11/2026.
- [x] **d) Menus.** No celular, o menu de baixo passou de 8 a 10 px em maiúsculas para 14 px em escrita normal ("Cestas", "Monte sua cesta", "Sacola", "WhatsApp"). A Sacola não fica mais preenchida de vinho o tempo todo, e o número de itens aparece num selo. No computador, o menu lateral ficou mais largo (176 px), com letra de 15 px, e "Ofertas" só fica em destaque quando está aberta. Feito em 30/11/2026.
- [x] **e) Padrão visual único, parte 1.** Fonte Atkinson Hyperlegible, feita para baixa visão, hospedada no site (licença SIL OFL, em `site/assets/fonts`). Como ela só tem normal e negrito, os 7 pesos de antes viram 2 na tela. Títulos pequenos em maiúsculas espaçadas ("CESTAS DONA ANTÔNIA", "PRÉVIA DA CESTA") viraram texto normal. Cantos padronizados em 12 px (botões e campos), 20 px (cartões) e redondo (selos), com uma sombra só para cartões. Os valores ficam em `site/storefront/design-tokens.css`. Feito em 30/11/2026.
- [ ] **e2) Padrão visual, parte 2:** aplicar a escala de 6 tamanhos (14, 16, 18, 22, 28 e 36) e a paleta fixa às regras antigas (`styles.css`, `experimento.css`, `visual-theme.css` e `mobile-responsive.css`), reduzindo os tons de creme e cinza quase iguais.
- [x] **c2) Cartões verticais (pedido do dono em 30/11/2026).** No Monte sua Cesta, nas Ofertas e nos Produtos Extras, os cartões passaram a ter a foto grande em cima, em 2 colunas no celular e em grade no computador. A página da cesta continua com o cartão horizontal, porque cada produto tem três ações. O − e + se ajusta à coluna sem ficar menor que 44 px. Também corrigidos: a barra de categorias do Monte, que ficava presa no topo cobrindo os produtos, e "WhatsApp" quebrando no meio da palavra no menu do celular de 320 px.
- [x] **c3) Produtos da cesta também verticais no celular (pedido do dono em 30/11/2026).** Foto grande em cima e 2 colunas. − e +, Tirar e Trocar ou adicionar ficam empilhados. Entre o − e o + fica só o número, porque a palavra "unidades" não cabia na coluna. A página ficou praticamente com a mesma altura de antes (cerca de 8.600 px em 390 px).
- [x] **f) Sacola e checkout.** Só apresentação e textos; o envio do pedido não mudou. A lista que repetia todos os produtos da cesta ficou recolhida em "Ver os 51 produtos", e a pessoa já vê o campo de telefone sem rolar. As palavras na tela caíram de 378 para 58. "Grande." virou "Cesta Grande", e o texto do pedido do Monte ficou curto. Saíram "Só mais um passo", a dica do DDD e o parágrafo "Ao confirmar…". "Limpar carrinho" só aparece com a lista aberta. Letra de no mínimo 14 px, botões de 44 px e formas de pagamento como opções grandes. Feito em 30/11/2026.
- [x] **g) Cortar textos desnecessários.** Início: saem "Cestas Dona Antônia" (repete o logo), "5 tamanhos" e "Entrega grátis a partir de R$ 75" no quadro de pagamento (já está no topo), e o quadro ficou com 2 linhas curtas. Cesta: saem "Prévia da cesta" (título e aviso), a nota dos produtos opcionais, e "Total ao adicionar esta cesta" vira "Total". O aviso do carrinho só aparece quando há algo a dizer ("Esta cesta já está no carrinho.", "Seu carrinho está com a cesta Grande."). Feito em 30/11/2026.
- [x] **h) Pedidos do dono em 30/11/2026.** No computador, os produtos da cesta ficam em 3 colunas, com foto quadrada (1:1) e botões empilhados como no celular. Entre o − e o + fica só o número, em todas as telas. A janela "Trocar ou adicionar" mostra as opções em cartões verticais, em 2 colunas. No checkout, a lista de produtos volta a aparecer inteira desde o início (saiu o botão "Ver os N produtos").
- [x] **i) Corredores e "Leve também" (pedido do dono em 30/11/2026).** A cesta passou de 5 para 10 corredores: Arroz, feijão e óleo; Açúcar, farinhas e bolo; Massas e molhos; Enlatados; Temperos; Café da manhã; Biscoitos e bebidas; Higiene; Lavanderia; Limpeza da casa. Cada produto das sessões da grade ganhou um papel: troca (284), leve também (204) ou oculto (24, como os chinelos). A janela "Trocar ou adicionar" mostra só outras marcas do mesmo produto. No fim de cada corredor, um bloco amarelo "Leve também" mostra um carrossel (2 produtos visíveis no celular, 3 no computador), com as ofertas primeiro. Embaixo ficam setas grandes dos dois lados e, entre elas, "Veja mais N produtos" (a pedido do dono, no lugar do botão que abria mais produtos para baixo). Os dados ficam em `site_basket_aisles`, `site_basket_product_types.aisle_key` e `site_basket_product_type_options.metadata.site_role`, e chegam ao site pela ação `basket_aisles` do `storefront-v2`. Sem essa resposta, a página volta aos 5 grupos antigos. No Admin, em Cestas, cada sessão tem o campo "Corredor no site" (com aviso quando está vazio), e cada produto tem a coluna "No site" (Troca de marca, Leve também ou Não mostrar). As duas mudanças entram no controle de versões da grade, então duas pessoas editando ao mesmo tempo não apagam o trabalho uma da outra.
- [x] **j) Produtos Extras só com o que não está na cesta (pedido do dono em 30/11/2026).** No lugar das 9 sanfonas fechadas, que repetiam sessões da cesta e tinham produtos trocados (amaciante em "Shampoo", limpador em "Esmaltes", vassoura em "Copos"), entram "Ofertas do dia" e 8 andares: Higiene, Bebê, Despensa, Casa, Cabelos, Beleza, Chinelos e Pets. Cada andar é um carrossel com botões de seção (Aerossol, Roll-on, Fraldas, Shampoo, Kits, Unhas...). Ofertas primeiro, depois os mais vendidos dos últimos 90 dias. A regra fica no banco (`site_extra_floors`, `site_extra_shelves` e `site_extra_shelves_v1()`): cada seção é uma regra de subcategoria do produto, e nenhum produto que está numa sessão da cesta aparece (exceto os marcados "Não mostrar" na cesta, como os chinelos). A busca fica no fim, como "Procurar outro produto". No Admin, a aba "Produtos Extras" edita andares e seções: nome, ordem, ligar e desligar, subcategoria, sub-subcategorias e palavras que o nome precisa ter ou não ter, com a contagem de produtos de cada seção.
- [x] **k) Fim da cesta bem marcado (pedido do dono em 30/11/2026).** Faixa verde "✓ Fim da Cesta X · N produtos · total" no fim da lista e Produtos Extras numa área azul com "Não fazem parte da cesta. Leve se quiser." O botão dos extras virou "＋ Adicionar ao pedido".

## Regras de cada rodada

- Uma mudança coerente por rodada. Antes de mudar, medir e capturar as telas atuais; depois, comparar.
- Não mexer em banco de dados, Edge Functions, cálculo de preço nem no envio do pedido. O total sempre vem do servidor.
- Testar:
  - `node --test`, com todos os testes passando.
  - Navegador real (Playwright), servindo o site local e consultando o servidor de produção só para leitura, com as gravações bloqueadas (`customer_*`, `submit_order` etc.).
  - Telas: celular de 390, 360 e 320 px, computador de 1366 e 1920 px, e letra ampliada em 30%.
  - O que conferir: nenhum botão menor que 44 px, nenhuma letra abaixo de 14 px, contraste ok, sem rolagem lateral, sem erros de JavaScript, as 6 tarefas da cesta com o total certo e o checkout abrindo.
- Subir a versão (`?v=`) de todo arquivo alterado.
- Publicar:
  1. Commit no ramo de trabalho, sem push forçado.
  2. Pull request.
  3. Esperar o CI passar.
  4. Merge (squash).
  5. Esperar o site publicar e repetir os testes no site no ar.
- Se algum teste falhar e não der para corrigir com segurança, não publicar: registrar aqui e avisar.

## Registro

| Data | Item | Pull request |
| --- | --- | --- |
| 30/11/2026 | a) "Trocar ou adicionar" e janelas mais curtas | [#1535](https://github.com/osvaldosereia/SUCEDOAN12/pull/1535) |
| 30/11/2026 | b) e c) Monte sua Cesta, Ofertas e Produtos Extras sem carrossel | [#1536](https://github.com/osvaldosereia/SUCEDOAN12/pull/1536) |
| 30/11/2026 | d) Menus legíveis e um só destaque | [#1537](https://github.com/osvaldosereia/SUCEDOAN12/pull/1537) |
| 30/11/2026 | e) Fonte legível, sem maiúsculas forçadas, cantos e sombras padronizados | [#1538](https://github.com/osvaldosereia/SUCEDOAN12/pull/1538) |
| 30/11/2026 | c2) Cartões verticais em 2 colunas no celular | [#1539](https://github.com/osvaldosereia/SUCEDOAN12/pull/1539) |
| 30/11/2026 | f) Tela de encomendar mais simples | [#1540](https://github.com/osvaldosereia/SUCEDOAN12/pull/1540) |
| 30/11/2026 | c3) Produtos da cesta verticais no celular | [#1541](https://github.com/osvaldosereia/SUCEDOAN12/pull/1541) |
| 30/11/2026 | g) e h) Textos cortados, cesta em 3 colunas, troca em cartões e lista do checkout aberta | [#1542](https://github.com/osvaldosereia/SUCEDOAN12/pull/1542) |
| 30/11/2026 | i) 10 corredores e "Leve também" em cada um | [#1543](https://github.com/osvaldosereia/SUCEDOAN12/pull/1543) |
| 30/11/2026 | i) "Leve também" em carrossel com setas; corredor e papel no Admin | [#1544](https://github.com/osvaldosereia/SUCEDOAN12/pull/1544) |
| 30/11/2026 | j) Produtos Extras em andares e seções, só com o que não está na cesta | [#1545](https://github.com/osvaldosereia/SUCEDOAN12/pull/1545) |
| 30/11/2026 | k) Fim da cesta bem marcado e Produtos Extras em faixa própria | [#1546](https://github.com/osvaldosereia/SUCEDOAN12/pull/1546) |
| 30/11/2026 | j) Admin: andares e seções de Produtos Extras | (este pull request) |
