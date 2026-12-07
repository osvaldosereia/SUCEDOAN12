// Tarefas que dependem de uma pessoa (criar modelo na Meta, pegar um link…). Aparecem como alertas do tipo "task"
// na seção Alertas do Admin, com o passo a passo. Para criar uma nova tarefa, basta acrescentar um item aqui:
// a chave (key) nunca muda; o servidor cria o alerta uma única vez.
export const ADMIN_TASKS = [
  {
    key: "postsale_feedback_enable",
    priority: 1,
    title: "Ligar a pesquisa de entrega (depois que a Meta aprovar o modelo)",
    why: "O modelo avaliacao_entrega_v1 já foi enviado à Meta e está em análise. Quando ele aparecer como Aprovado, o sistema pergunta como foi a entrega (Ótima, Boa, Ruim). \"Ótima\" recebe o botão para avaliar no Google; \"Ruim\" vira um alerta aqui. Começa desligado.",
    steps: [
      "Confira em WhatsApp Manager > Modelos de mensagem se avaliacao_entrega_v1 está \"Aprovado\".",
      "Abra o SQL Editor do Supabase (botão abaixo), cole o texto abaixo e clique em Run. Isso liga o MODO TESTE: só o seu número de teste recebe.",
      "Faça uma entrega de teste e veja se a pergunta chega e se os 3 botões respondem.",
      "Quando estiver satisfeito, rode o segundo comando (copie do mesmo texto) para ligar para todos os clientes. Para desligar a qualquer momento, rode o terceiro.",
    ],
    copy: "-- 1) modo teste\ninsert into postsale_settings_v1 (feature, mode) values ('FEEDBACK','test') on conflict (feature) do update set mode='test', updated_at=now();\n\n-- 2) ligar para todos\nupdate postsale_settings_v1 set mode='on', updated_at=now() where feature='FEEDBACK';\n\n-- 3) desligar\nupdate postsale_settings_v1 set mode='off', updated_at=now() where feature='FEEDBACK';",
    links: [
      { label: "Abrir modelos de mensagem da Meta", url: "https://business.facebook.com/latest/whatsapp_manager/message_templates" },
      { label: "Abrir o SQL Editor do Supabase", url: "https://supabase.com/dashboard/project/ssbesxgaijknwsjbsbcz/sql/new" },
    ],
  },
  {
    key: "privacy_page_review",
    priority: 2,
    title: "Revisar a página de privacidade do site",
    why: "O site agora acompanha a navegação dentro do próprio sistema e mostra um aviso. A página explica isso em linguagem simples, mas convém alguém de confiança (contador ou advogado) conferir.",
    steps: [
      "Abra a página pelo botão abaixo e leia com calma.",
      "Confira se o texto combina com o que a loja realmente faz e se o contato para pedir exclusão de dados é o certo.",
      "Peça ao Claude qualquer ajuste de texto (por exemplo, incluir razão social e CNPJ).",
    ],
    links: [{ label: "Abrir página de privacidade", url: "https://donaantonia.com.br/site/privacidade.html" }],
  },
];
