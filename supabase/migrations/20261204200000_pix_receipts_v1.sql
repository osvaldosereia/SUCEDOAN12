-- Comprovante de Pix lido pela ANA: avisos internos na conversa (só a equipe vê) e registro do que já foi lido.
-- Só o servidor (service_role) lê e escreve; sem política, a API pública não acessa.

create table if not exists public.attendance_notes_v1 (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null,
  kind text not null check (char_length(kind) between 1 and 40),
  text text not null check (char_length(text) <= 2000),
  data jsonb not null default '{}'::jsonb,
  related_message_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists attendance_notes_v1_conversation_idx on public.attendance_notes_v1 (conversation_id, created_at);
create unique index if not exists attendance_notes_v1_related_kind_idx on public.attendance_notes_v1 (related_message_id, kind);

create table if not exists public.pix_receipt_reads_v1 (
  message_id uuid primary key,
  conversation_id uuid not null,
  status text not null check (status in ('pending','receipt','not_receipt','skipped','failed')),
  attempts integer not null default 0,
  result jsonb,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.attendance_notes_v1 enable row level security;
alter table public.pix_receipt_reads_v1 enable row level security;
revoke all on public.attendance_notes_v1 from public, anon, authenticated;
revoke all on public.pix_receipt_reads_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.attendance_notes_v1 to service_role;
grant select, insert, update, delete on public.pix_receipt_reads_v1 to service_role;

-- Chave do Admin (Admin › WhatsApp › ANA): "Comprovante de Pix". Começa ligada; dá para desligar sem publicar nada.
alter table public.whatsapp_ana_switches_v1 drop constraint if exists whatsapp_ana_switches_v1_feature_check;
alter table public.whatsapp_ana_switches_v1 add constraint whatsapp_ana_switches_v1_feature_check
  check (feature in ('ANA_BUTTONS','ANA_PHOTOS','ANA_VOICE','ANA_FOLLOWUP','ANA_ORDERS','ANA_PIX_RECEIPT'));
insert into public.whatsapp_ana_switches_v1 (feature, mode) values ('ANA_PIX_RECEIPT', 'on') on conflict (feature) do nothing;

-- A partir de agora: só mensagens novas (as de antes não viram aviso).
insert into public.pix_receipt_reads_v1 (message_id, conversation_id, status, attempts)
select m.id, m.conversation_id, 'skipped', 0
from public.whatsapp_messages_v1 m
where m.direction = 'inbound' and m.message_type in ('image','document') and m.created_at > now() - interval '3 hours'
on conflict (message_id) do nothing;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'pix-receipt-sweep-v1') then
    perform cron.unschedule('pix-receipt-sweep-v1');
  end if;
end
$$;

select cron.schedule('pix-receipt-sweep-v1', '* * * * *', $cron$
  select net.http_post(
    url := 'https://ssbesxgaijknwsjbsbcz.supabase.co/functions/v1/whatsapp-pix-receipt-v1',
    headers := jsonb_build_object('Content-Type','application/json','x-alert-key',(select decrypted_secret from vault.decrypted_secrets where name='order_alert_key_v1')),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
$cron$);
