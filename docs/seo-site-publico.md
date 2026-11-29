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

1. **Peso das imagens (medido em 29/11/2026, celular 390 px):**
   - Página inicial: 465 KB no total e LCP de 1,6 s. Está bom.
   - Página de uma cesta: 1,4 MB, quase tudo fotos de produto em PNG de 100 a 200 KB cada, servidas por `raw.githubusercontent.com`.
   - Servir as mesmas fotos pelo próprio domínio (GitHub Pages) não muda a velocidade: ambos passam pelo mesmo CDN e o tempo foi igual nos testes. Não vale o risco.
   - O ganho real é converter as fotos para WebP (cerca de 70% menor). Isso exige mudar o fluxo de envio de imagens do Admin para gerar o WebP e atualizar os endereços no banco. Fica como decisão do dono; não foi feito.
2. **Páginas por cesta/categoria:** hoje a loja é uma página só. Páginas próprias (por exemplo, uma por cesta) dariam mais portas de entrada pelo Google, mas exigem decisão de produto.
3. **Google Meu Negócio:** cadastrar/atualizar a ficha da Dona Antônia (endereço, horários, telefone, link da loja) é o maior ganho local para Cuiabá e Várzea Grande. Só o dono pode fazer.
4. **Search Console:** após esta publicação, enviar `https://donaantonia.com.br/sitemap.xml` e pedir indexação de `/site/`.
5. **Raiz do domínio:** `https://donaantonia.com.br/` redireciona para `/site/` e está marcada como `noindex`, com canonical para `/site/`. Está correto; não mexer.
