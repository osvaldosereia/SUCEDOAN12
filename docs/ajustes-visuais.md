# Ajustes de visual e usabilidade do site público

Lista de trabalho das rodadas de ajuste do site público (`/site/`), combinada com o dono da loja em 30/11/2026. Cada rodada pega o próximo item, analisa, ajusta, testa e publica.

## Princípio

Simplificar: menos é mais. Tirar textos desnecessários (as pessoas não leem). O público tem pouca familiaridade com sites, e muitos clientes são idosos. Por isso: letra de no mínimo 14 px, botões de no mínimo 44 a 48 px, botões que dizem o que fazem e nada de carrossel lateral.

## Lista

- [x] **a) Rótulo "Outras marcas de …" na cesta.** Nas 5 cestas, a maioria das posições mistura tipos de produto: café com chá e cápsulas, açúcar com geleias e leite condensado, óleo com azeite e molho para salada, sabão em barra com prendedores, bucha com chinelos. O botão passou a se chamar **Trocar ou adicionar**. A janela ficou sem textos de explicação, e "Tirar da cesta?" não cita mais o nome da posição (antes podia dizer "açúcar" para uma geleia). Feito em 30/11/2026.
- [ ] **b) Monte sua Cesta** sem carrosséis: busca no topo, categorias em botões, produtos em lista/grade vertical com foto, preço e − e +, e uma barra fixa com quanto falta para o pedido mínimo de R$ 75 e o botão de finalizar.
- [ ] **c) Produtos extras na cesta e Ofertas** sem carrosséis, no mesmo padrão.
- [ ] **d) Menus.** No celular, o menu de baixo está com texto de 9 a 10 px em maiúsculas. No computador, o menu lateral destaca "Início" e "Ofertas" ao mesmo tempo: destacar só a página atual.
- [ ] **e) Padrão visual único:** fonte legível no site todo, 6 tamanhos (14, 16, 18, 22, 28 e 36), 3 pesos, paleta fixa (vinho, vinho escuro, creme, branco, verde e mostarda para oferta), 3 raios (12, 20 e redondo), 1 a 2 sombras e 1 cor de borda. Títulos pequenos em maiúsculas viram texto normal.
- [ ] **f) Sacola e checkout** no mesmo padrão, mais simples.
- [ ] **g) Cortar textos desnecessários** em todas as páginas, como "Prévia da cesta: ela ainda não está no carrinho", rótulos repetidos e avisos longos.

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
| 30/11/2026 | a) "Trocar ou adicionar" e janelas mais curtas | (preencher) |
