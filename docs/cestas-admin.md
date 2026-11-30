# Cestas no Admin

Atualizado em 30/11/2026.

## Como a tela funciona

- **Sessão** é um grupo de produtos parecidos (ex.: Arroz). **Produto** é cada item da sessão; ele tem uma quantidade em cada cesta. Quantidade 0 deixa o produto só como opção de troca no site.
- **Editar por sessão**: cada sessão abre uma tabela com os produtos nas linhas e as cestas nas colunas, com o total de unidades da sessão em cada cesta no rodapé. Várias sessões podem ficar abertas ao mesmo tempo (**Abrir todas / Fechar todas**). Sessões alteradas e ainda não salvas ficam marcadas.
- **Ver por cesta**: mostra o que vai em uma cesta (quantidade, preço por unidade, total da linha), o preço na loja, a soma de venda, o custo, o markup e a margem. Os produtos que a loja não consegue vender aparecem destacados.
- **Gerenciar cestas**: nome, descrição, foto e ordem de cada cesta, e a situação (ativar, tirar da loja ou trazer uma cesta antiga para a grade como rascunho). Tirar da loja mantém a cesta na grade como rascunho, com a composição guardada. A última cesta ativa não pode ser tirada da loja.
- **Histórico**: cada gravação fica registrada com quem salvou e o que mudou. **Carregar no editor** coloca uma versão anterior na tela; nada muda na loja até salvar. São guardadas as 200 gravações mais recentes.
- O preço da cesta aceita vírgula (`199,90`), ponto e separador de milhar.
- Mudar de seção no menu e voltar para Cestas não descarta o que ainda não foi salvo.

## Duas pessoas editando ao mesmo tempo

A gravação é mesclada por sessão. O Admin envia a versão de cada sessão e preço que carregou:

- sessões que só você mudou valem como você deixou;
- sessões que só outra pessoa mudou são mantidas como ela salvou;
- se as duas mudaram a mesma sessão (ou o mesmo preço), nada é gravado e o Admin oferece carregar a versão atual daquela sessão, mantendo suas outras alterações na tela.

A regra fica em `supabase/functions/_shared/basket-grid-merge-v1.mjs`.

## Desativar um produto da composição

Ao desativar um produto em **Produtos**, a quantidade dele em cada cesta passa para o produto mais parecido da mesma sessão (ativo, com saldo e preço mais próximo). Sem substituto, nada muda e o Admin avisa. A gravação aparece no histórico como "Produto desativado (troca automática)".

## Alerta no menu

O item **Cestas** do menu mostra um número quando produtos da composição das cestas ativas não podem ser vendidos (vermelho) ou vencem em até 7 dias (laranja). O número é atualizado ao entrar no Admin, a cada 15 minutos e depois de salvar.

## Publicação

1. Aplicar a migração `supabase/migrations/20261130120000_site_basket_grid_versions_v1.sql` (tabela do histórico). Sem ela, tudo funciona, mas o histórico mostra que ainda não está ativo.
2. A função `site-admin-v1` é publicada pelo workflow ao entrar na `main`.
