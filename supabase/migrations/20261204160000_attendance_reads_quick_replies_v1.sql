-- Atendimento no celular, etapa 2: "lida pela equipe" guardada no servidor.
-- (As respostas prontas usam a tabela que já existe, attendance_quick_replies_v1.)
-- Só o servidor (service_role) lê e escreve; sem política, ninguém acessa pela API pública.

create table if not exists public.attendance_conversation_reads_v1 (
  conversation_id uuid primary key references public.conversations (id) on delete cascade,
  last_read_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.attendance_conversation_reads_v1 enable row level security;
revoke all on public.attendance_conversation_reads_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.attendance_conversation_reads_v1 to service_role;

-- Tudo o que já existe hoje começa como lido; só mensagens novas contam como não lidas.
insert into public.attendance_conversation_reads_v1 (conversation_id, last_read_at)
select id, now() from public.conversations
on conflict (conversation_id) do nothing;
