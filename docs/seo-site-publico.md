# SEO do site público

Análise de 29/11/2026 de `https://donaantonia.com.br/site/`.

## O que foi encontrado

| Ponto | Situação antes | Situação agora |
|---|---|---|
| Carregamento | A página inteira ficava escondida até a verificação de manutenção responder (até 10 s). O Google e o cliente viam "Verificando a loja…". | A loja aparece direto. A tela de manutenção só entra se a manutenção estiver ligada. |
| Título | "Cestas Dona Antônia" | "Cesta básica em Cuiabá e Várzea Grande \| Dona Antônia" |
| Descrição | Genérica | Cita entrega em Cuiabá e Várzea Grande |
| Canonical | Ausente | `https://donaantonia.com.br/site/` |
| Prévia ao compartilhar (Open Graph/Twitter) | Ausente | Título, descrição e foto da cesta |
| Dados estruturados | Ausentes | `GroceryStore` com telefone e áreas atendidas |
| `robots.txt` | 404 | Criado: bloqueia Admin, entregador, pedido, acompanhar |
| `sitemap.xml` | 404 | Criado com `/site/` |
| H1 | 2 (um da tela de manutenção) | 1 ("Escolha sua cesta") |

## Ainda pendente

1. **Peso das imagens:** `site/img` tem cerca de 158 MB no repositório. Converter para WebP, redimensionar e servir fora do GitHub melhora a velocidade (LCP) no celular.
2. **Páginas por cesta/categoria:** hoje a loja é uma página só. Páginas próprias (por exemplo, uma por cesta) dariam mais portas de entrada pelo Google, mas exigem decisão de produto.
3. **Google Meu Negócio:** cadastrar/atualizar a ficha da Dona Antônia (endereço, horários, telefone, link da loja) é o maior ganho local para Cuiabá e Várzea Grande. Só o dono pode fazer.
4. **Search Console:** após esta publicação, enviar `https://donaantonia.com.br/sitemap.xml` e pedir indexação de `/site/`.
5. **Raiz do domínio:** `https://donaantonia.com.br/` redireciona para `/site/` e está marcada como `noindex`, com canonical para `/site/`. Está correto; não mexer.
