// Tarefas que dependem de uma pessoa (criar modelo na Meta, pegar um link…). Aparecem como alertas do tipo "task"
// na seção Alertas do Admin, com o passo a passo. Para criar uma nova tarefa, basta acrescentar um item aqui:
// a chave (key) nunca muda; o servidor cria o alerta uma única vez.
export const ADMIN_TASKS = [
  {
    key: "postsale_feedback_enable",
    priority: 1,
    title: "Ligar a pesquisa de entrega (depois que a Meta aprovar o modelo)",
    why: "O modelo avaliacao_entrega_v1 já está Aprovado na Meta. Falta rodar a migração do pós-venda e ligar. Aí o sistema pergunta como foi a entrega (Ótima, Boa, Ruim): \"Ótima\" recebe o botão para avaliar no Google; \"Ruim\" vira um alerta aqui. Começa desligado.",
    steps: [
      "PRIMEIRO rode a migração do pós-venda (tarefa \"Rodar as migrações pendentes\", logo abaixo). Sem ela os comandos a seguir dão erro.",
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
  {
    key: "run_pending_migrations",
    priority: 1,
    title: "Rodar as migrações pendentes (pós-venda e cupons)",
    why: "Duas migrações ainda não foram rodadas no banco: a do pós-venda (avaliação da entrega) e a dos cupons de desconto. Enquanto não rodarem, essas duas funções não existem. A dos cupons mexe na criação de pedidos, então depois de rodar me diga \"pode publicar\" para eu liberar a parte do site.",
    steps: [
      "Abra o SQL Editor do Supabase pelo botão abaixo.",
      "Abra o arquivo \"Migracao pos-venda avaliacao da entrega.sql\", copie tudo, cole no editor e clique em Run. Deve terminar sem erro.",
      "Faça o mesmo com o arquivo \"Migracao cupons de desconto.sql\".",
      "Volte ao Claude e diga \"pode publicar\" para liberar os cupons no site.",
    ],
    copy: null,
    links: [{ label: "Abrir o SQL Editor do Supabase", url: "https://supabase.com/dashboard/project/ssbesxgaijknwsjbsbcz/sql/new" }],
  },
  {
    key: "invoice_whatsapp_enable",
    priority: 1,
    title: "Nota fiscal pelo WhatsApp: criar o modelo na Meta e ligar",
    why: "Quando a NF-e é autorizada, o sistema pode enviar o PDF da nota ao WhatsApp do cliente. Já está instalado, mas DESLIGADO. Fora da janela de 24 h do cliente a Meta só deixa enviar por um modelo aprovado, e ele ainda não existe.",
    steps: [
      "Em WhatsApp Manager > Modelos de mensagem, crie um modelo chamado nota_fiscal_v1: categoria Utilidade, idioma Português (BR), cabeçalho do tipo Documento (anexe um PDF qualquer como exemplo).",
      "Texto do corpo: Olá, {{1}}! Segue a nota fiscal (NF-e {{2}}) do seu pedido {{3}} na Dona Antônia. Obrigado pela compra!",
      "Enquanto a Meta analisa, nada é enviado. Quando aparecer como Aprovado, rode no SQL Editor o comando de teste (só números de teste recebem) e depois o de ligar para todos.",
      "O comando de ligar só vale para notas autorizadas depois dele; notas antigas não são enviadas aos clientes.",
    ],
    copy: "-- 1) modo teste\nupdate invoice_whatsapp_settings_v1 set mode='test', since=now(), updated_at=now() where id=1;\n\n-- 2) ligar para todos\nupdate invoice_whatsapp_settings_v1 set mode='on', since=now(), updated_at=now() where id=1;\n\n-- 3) desligar\nupdate invoice_whatsapp_settings_v1 set mode='off', updated_at=now() where id=1;",
    links: [
      { label: "Abrir modelos de mensagem da Meta", url: "https://business.facebook.com/latest/whatsapp_manager/message_templates" },
      { label: "Abrir o SQL Editor do Supabase", url: "https://supabase.com/dashboard/project/ssbesxgaijknwsjbsbcz/sql/new" },
    ],
  },
  {
    key: "pix_prepaid_enable",
    priority: 1,
    title: "Ligar o \"Pix antecipado\" pela ANA (marca como pago quando o cliente manda o comprovante)",
    why: "Quando o cliente envia o comprovante de Pix e o valor bate com UM pedido dele, a ANA marca o pedido como \"Pago antecipado\" e o entregador vê isso no card em /entregas. Já está instalado, mas DESLIGADO. A ANA pode errar ou receber comprovante falso, então cada marcação gera um aviso aqui para você conferir no extrato.",
    steps: [
      "Rode primeiro a migração \"20261207150000_pix_prepaid_v1\" no SQL Editor (a tarefa de migrações pendentes explica como).",
      "O sistema só aceita comprovante em que o recebedor contenha \"sereia\" (nome visto nos comprovantes já lidos). Se a conta que recebe o Pix mudar, ajuste o texto no comando abaixo.",
      "Rode o comando para ligar. Para desligar, rode o outro.",
      "Cada pedido marcado cria um aviso \"Pix antecipado\" aqui: confira o valor no extrato do banco.",
    ],
    copy: "-- ligar\nupdate pix_prepaid_settings_v1 set mode='on', updated_at=now() where id=1;\n\n-- trocar quem pode receber o Pix (pedaços do nome, separados por vírgula)\nupdate pix_prepaid_settings_v1 set receiver_hints='sereia', updated_at=now() where id=1;\n\n-- desligar\nupdate pix_prepaid_settings_v1 set mode='off', updated_at=now() where id=1;",
    links: [{ label: "Abrir o SQL Editor do Supabase", url: "https://supabase.com/dashboard/project/ssbesxgaijknwsjbsbcz/sql/new" }],
  },
  {
    key: "fix_ncm_and_pending_invoice",
    priority: 1,
    title: "Corrigir o NCM de 2 produtos e a nota 000507 do DC104 (pendente no Bling)",
    why: "A nota 000507 (pedido DC104) ficou \"Pendente\" no Bling e não foi autorizada. Dois produtos dela estão sem NCM no Bling, que é a causa provável. O sistema já não trava os outros pedidos por isso, mas o cliente do DC104 está sem nota.",
    steps: [
      "No Bling, abra os produtos \"Biscoito Recheado Chocolate Bono 90 g\" (7891000376843) e \"Farinha de Trigo Campesina 1 kg\" (7896348904185) e preencha o NCM.",
      "Abra a nota 000507 no Bling, veja o motivo da pendência e autorize.",
      "Se a nota continuar com erro, abra o pedido DC104 no Admin e use \"Tentar a nota de novo\".",
    ],
    copy: null,
    links: [{ label: "Abrir notas fiscais no Bling", url: "https://www.bling.com.br/notas.fiscais.php" }],
  },
  {
    key: "fix_product_gtins",
    priority: 2,
    title: "Corrigir o código de barras (GTIN) de 5 produtos e 1 cadastro no Bling",
    why: "Produto sem GTIN válido não entra no Bling e trava pedido e nota. Estes precisam de ajuste manual.",
    steps: [
      "Sem código de barras: Leite UHT Itambé, Sabão em Barra Assim, Sardinha Robinson, Mistura de Fubá Emegê. Abra cada um no Admin e preencha o código de barras.",
      "GTIN inválido: Sabão em Pó Amacitel 800g está com 896040708708. Confira na embalagem e corrija.",
      "Cozedor Elétrico de Ovos: o Bling recusou o cadastro (erro 400). Abra o produto no Bling, confira os campos obrigatórios e salve.",
    ],
    copy: null,
    links: [],
  },
  {
    key: "ana_offers_decision",
    priority: 3,
    title: "Decidir se a ANA faz ofertas depois do pedido",
    why: "Você ficou de analisar se a ANA deve oferecer algo ao cliente logo depois do pedido (por exemplo, itens que combinam). Nada foi construído; aguardo sua decisão.",
    steps: [
      "Pense se quer isso e, se quiser, o que ela pode oferecer e em que momento.",
      "Quando decidir, responda ao Claude no chat.",
    ],
    copy: null,
    links: [],
  },
];
