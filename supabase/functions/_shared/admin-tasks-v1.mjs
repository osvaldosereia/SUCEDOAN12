// Tarefas que dependem de uma pessoa (criar modelo na Meta, pegar um link…). Aparecem como alertas do tipo "task"
// na seção Alertas do Admin, com o passo a passo. Para criar uma nova tarefa, basta acrescentar um item aqui:
// a chave (key) nunca muda; o servidor cria o alerta uma única vez.
export const ADMIN_TASKS = [
  {
    key: "google_review_link",
    priority: 1,
    title: "Pegar o link de avaliação do Google da loja",
    why: "Sem esse link, o pós-venda não consegue mandar o botão \"Avaliar no Google\" para quem gostou da entrega.",
    steps: [
      "Entre em business.google.com com a conta que administra o perfil da Dona Antônia.",
      "Abra o perfil da loja e clique em \"Pedir avaliações\" (ou \"Ask for reviews\").",
      "Copie o link curto que aparece (começa com g.page ou search.google.com).",
      "Cole o link na conversa com o Claude e escreva: \"link de avaliação do Google: ...\".",
    ],
    links: [{ label: "Abrir Perfil da Empresa no Google", url: "https://business.google.com/" }],
  },
  {
    key: "meta_template_delivery_feedback",
    priority: 2,
    title: "Criar na Meta o modelo \"avaliação da entrega\"",
    why: "É a mensagem enviada depois da entrega perguntando como foi. Só pode ser enviada fora da janela de 24 horas se a Meta aprovar o modelo antes (leva de minutos a 1 dia).",
    steps: [
      "Abra o WhatsApp Manager > Modelos de mensagem > Criar modelo.",
      "Categoria: Utilidade (a Meta pode mudar para Marketing; tudo bem). Idioma: Português (BR).",
      "Nome: avaliacao_entrega_v1 (letras minúsculas e sublinhado).",
      "Cole o texto abaixo no corpo. {{1}} é o primeiro nome e {{2}} é o código do pedido.",
      "Em Botões, escolha \"Resposta rápida\" e crie 3: Ótima, Boa, Ruim.",
      "Envie para análise. Quando aparecer \"Aprovado\", avise o Claude para ligar o envio.",
    ],
    copy: "Olá, {{1}}! Seu pedido {{2}} da Dona Antônia foi entregue. 🧺\n\nComo foi a sua experiência com a entrega?",
    links: [{ label: "Abrir modelos de mensagem da Meta", url: "https://business.facebook.com/latest/whatsapp_manager/message_templates" }],
  },
  {
    key: "birthday_discount_decision",
    priority: 3,
    title: "Definir o desconto de aniversário e criar o modelo na Meta",
    why: "O cadastro agora pergunta o mês do aniversário. Falta decidir quanto de desconto dar e criar a mensagem que vai avisar o cliente no mês dele.",
    steps: [
      "Decida o benefício: porcentagem (ex.: 10%) ou valor fixo, o valor mínimo do pedido e se vale só uma vez no mês.",
      "Conte a decisão ao Claude, que prepara o desconto no site.",
      "No WhatsApp Manager > Modelos de mensagem, crie um modelo de categoria Marketing, nome aniversario_desconto_v1, idioma Português (BR).",
      "Cole o texto abaixo. {{1}} é o primeiro nome e {{2}} é o desconto (ex.: 10%).",
      "Adicione o botão \"Acessar site\" (URL) com https://donaantonia.com.br e envie para análise.",
    ],
    copy: "Parabéns, {{1}}! 🎂\n\nNeste mês de aniversário a Dona Antônia tem um presente para você: {{2}} de desconto no seu pedido. É só pedir pelo nosso site.",
    links: [{ label: "Abrir modelos de mensagem da Meta", url: "https://business.facebook.com/latest/whatsapp_manager/message_templates" }],
  },
  {
    key: "privacy_page_review",
    priority: 4,
    title: "Revisar a página de privacidade do site",
    why: "O site agora acompanha a navegação dentro do próprio sistema e mostra um aviso. A página explica isso em linguagem simples, mas convém alguém de confiança (contador ou advogado) conferir.",
    steps: [
      "Abra a página pelo botão abaixo e leia com calma.",
      "Confira se o texto combina com o que a loja realmente faz e se o contato para pedir exclusão de dados é o certo.",
      "Peça ao Claude qualquer ajuste de texto (por exemplo, incluir razão social e CNPJ).",
    ],
    links: [{ label: "Abrir página de privacidade", url: "https://donaantonia.com.br/privacidade.html" }],
  },
  {
    key: "supabase_plan_and_traffic",
    priority: 5,
    title: "Informar o plano do Supabase e quantas visitas o site recebe por dia",
    why: "O rastreio guarda alguns milhares de eventos por dia. Com essas duas informações o Claude ajusta os limites para o banco não encher.",
    steps: [
      "No painel do Supabase, abra Settings > Billing e veja o nome do plano (Free, Pro...).",
      "Se tiver número de visitas por dia (Instagram, Google ou outro), anote a média.",
      "Conte ao Claude na conversa.",
    ],
    links: [{ label: "Abrir o painel do Supabase", url: "https://supabase.com/dashboard/project/ssbesxgaijknwsjbsbcz/settings/billing/subscription" }],
  },
];
