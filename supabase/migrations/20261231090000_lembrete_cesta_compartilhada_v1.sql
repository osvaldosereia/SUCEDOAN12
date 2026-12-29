-- Lembrete no WhatsApp para quem compartilhou uma cesta e pediu para ser lembrado antes de o preço vencer.
-- O número só entra aqui quando a pessoa escreve e toca em "Quero o lembrete". É apagado depois de 30 dias.
create table if not exists public.shared_basket_reminders_v1 (
  id uuid primary key default gen_random_uuid(),
  share_id uuid not null references public.shared_baskets_v1(id) on delete cascade,
  phone_e164 text not null check (phone_e164 ~ '^\+[0-9]{12,13}$'),
  send_on date not null,
  status text not null default 'pending' check (status in ('pending','sending','accepted','failed','uncertain','suppressed')),
  consent_text text not null,
  attempt_count integer not null default 0,
  last_error text,
  provider_message_id text,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Um lembrete esperando por número: compartilhar outra cesta troca o lembrete, não soma.
create unique index if not exists shared_basket_reminders_pending_idx on public.shared_basket_reminders_v1 (phone_e164) where status = 'pending';
create index if not exists shared_basket_reminders_share_idx on public.shared_basket_reminders_v1 (share_id);
alter table public.shared_basket_reminders_v1 enable row level security;
revoke all on public.shared_basket_reminders_v1 from public, anon, authenticated;
grant select, insert, update, delete on public.shared_basket_reminders_v1 to service_role;

-- Marca o lembrete para 2 dias depois, sem passar do último dia do preço.
create or replace function public.shared_basket_remind_v1(p_code text, p_phone text, p_consent_text text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_today date := (now() at time zone 'America/Cuiaba')::date;
  v_phone text := coalesce(public.canonical_whatsapp_e164_br_v2(p_phone), p_phone);
  v_share public.shared_baskets_v1%rowtype;
  v_send date;
begin
  select * into v_share from public.shared_baskets_v1 where code = upper(btrim(p_code)) and not retired;
  if not found then return jsonb_build_object('ok', false, 'error', 'shared_basket_not_found'); end if;
  if v_share.valid_on <= v_today then return jsonb_build_object('ok', false, 'error', 'shared_basket_expired'); end if;
  v_send := least(v_today + 2, v_share.valid_on);
  insert into public.shared_basket_reminders_v1 (share_id, phone_e164, send_on, consent_text)
  values (v_share.id, v_phone, v_send, left(p_consent_text, 400))
  on conflict (phone_e164) where status = 'pending'
  do update set share_id = excluded.share_id, send_on = excluded.send_on, consent_text = excluded.consent_text,
                created_at = now(), updated_at = now();
  return jsonb_build_object('ok', true, 'send_on', v_send);
end
$function$;

-- Separa os lembretes que devem sair agora. Quem já pediu ou não quer promoções não recebe.
create or replace function public.shared_basket_reminders_claim_v1(p_limit integer default 20)
returns table (id uuid, phone_e164 text, code text, size_key text, price_cents integer, valid_on date)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_today date := (now() at time zone 'America/Cuiaba')::date;
  v_row record;
  v_share jsonb;
  v_reason text;
begin
  for v_row in
    select r.id, r.phone_e164, r.created_at, s.code, s.size_key, s.valid_on, s.retired
    from public.shared_basket_reminders_v1 r join public.shared_baskets_v1 s on s.id = r.share_id
    where r.status = 'pending' and r.send_on <= v_today
    order by r.send_on, r.created_at
    limit greatest(1, least(p_limit, 50))
    for update of r skip locked
  loop
    v_share := null;
    v_reason := case
      when v_row.retired or v_row.valid_on < v_today then 'expired'
      when exists (
        select 1 from public.orders o left join public.customers c on c.id = o.customer_id
        where o.created_at >= v_row.created_at and o.cancelled_at is null and o.status is distinct from 'cancelled'
          and v_row.phone_e164 in (public.canonical_whatsapp_e164_br_v2(o.phone_e164), public.canonical_whatsapp_e164_br_v2(c.primary_whatsapp_e164))
      ) then 'already_ordered'
      when exists (
        select 1 from public.marketing_customer_consent_current_v1 m
        where m.consent_state = 'opt_out' and public.canonical_whatsapp_e164_br_v2(m.phone_e164) = v_row.phone_e164
      ) then 'opt_out'
    end;
    if v_reason is null then
      v_share := public.shared_basket_resolve_v1(v_row.code, false);
      if (v_share->>'ok')::boolean is not true or coalesce((v_share->>'price_cents')::integer, 0) <= 0 then v_reason := 'basket_unavailable'; end if;
    end if;
    if v_reason is not null then
      update public.shared_basket_reminders_v1 r set status = 'suppressed', last_error = v_reason, updated_at = now() where r.id = v_row.id;
      continue;
    end if;
    update public.shared_basket_reminders_v1 r set status = 'sending', attempt_count = r.attempt_count + 1, last_error = null, updated_at = now() where r.id = v_row.id;
    id := v_row.id; phone_e164 := v_row.phone_e164; code := v_row.code; size_key := v_row.size_key;
    price_cents := (v_share->>'price_cents')::integer; valid_on := v_row.valid_on;
    return next;
  end loop;
end
$function$;

revoke all on function public.shared_basket_remind_v1(text, text, text) from public, anon, authenticated;
revoke all on function public.shared_basket_reminders_claim_v1(integer) from public, anon, authenticated;
grant execute on function public.shared_basket_remind_v1(text, text, text) to service_role;
grant execute on function public.shared_basket_reminders_claim_v1(integer) to service_role;

-- Das 9h às 17h45 de Cuiabá, a cada 15 minutos. Só chama a função se houver lembrete para hoje
-- ou se o modelo ainda precisa ser criado ou aprovado na Meta.
select cron.schedule('shared-basket-reminder-v1', '*/15 13-21 * * *', $cron$
  select net.http_post(
    url := 'https://ssbesxgaijknwsjbsbcz.supabase.co/functions/v1/shared-basket-reminder-v1',
    headers := jsonb_build_object('Content-Type','application/json','x-alert-key',(select decrypted_secret from vault.decrypted_secrets where name='order_alert_key_v1')),
    body := '{"sweep":true}'::jsonb,
    timeout_milliseconds := 55000
  )
  where exists (select 1 from public.shared_basket_reminders_v1 where status = 'pending' and send_on <= (now() at time zone 'America/Cuiaba')::date)
     or not exists (select 1 from public.whatsapp_templates_v1 where name = 'lembretecesta0975v1' and status in ('APPROVED','REJECTED'));
$cron$);
select cron.schedule('shared-basket-reminders-retention-v1', '43 5 * * *', $cron$
  delete from public.shared_basket_reminders_v1 where created_at < now() - interval '30 days';
$cron$);
