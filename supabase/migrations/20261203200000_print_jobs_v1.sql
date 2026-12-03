-- Fila de impressão: ao concluir a separação, o sistema cria a etiqueta e o pedido; o computador da loja (estação) imprime.
create table if not exists public.print_jobs_v1 (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  order_id uuid not null,
  kind text not null check (kind in ('label','ticket')),
  source text not null default 'separation',
  status text not null default 'pending' check (status in ('pending','claimed','done','failed')),
  attempts integer not null default 0,
  claimed_at timestamptz,
  claimed_by text,
  done_at timestamptz,
  error text
);
create unique index if not exists print_jobs_v1_unique_idx on public.print_jobs_v1 (order_id, kind, source);
create index if not exists print_jobs_v1_status_idx on public.print_jobs_v1 (status, created_at);
alter table public.print_jobs_v1 enable row level security;
revoke all on table public.print_jobs_v1 from public, anon, authenticated;
grant all on table public.print_jobs_v1 to service_role;

create or replace function public.print_jobs_enqueue_v1(p_order_id uuid, p_source text default 'separation')
 returns integer language plpgsql security definer set search_path to ''
as $function$
declare v_count integer;
begin
  insert into public.print_jobs_v1(order_id,kind,source) values (p_order_id,'label',coalesce(p_source,'separation')),(p_order_id,'ticket',coalesce(p_source,'separation'))
    on conflict (order_id,kind,source) do nothing;
  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;

create or replace function public.print_jobs_claim_v1(p_station text, p_limit integer default 6)
 returns setof public.print_jobs_v1 language plpgsql security definer set search_path to ''
as $function$
begin
  return query
  with picked as (
    select id from public.print_jobs_v1
    where created_at > now() - interval '2 days'
      and (status='pending'
        or (status='claimed' and claimed_at < now() - interval '2 minutes' and attempts < 5)
        or (status='failed' and attempts < 5 and claimed_at < now() - interval '1 minute'))
    order by created_at
    limit greatest(1, least(coalesce(p_limit,6),20))
    for update skip locked
  )
  update public.print_jobs_v1 j
     set status='claimed', claimed_at=now(), claimed_by=left(coalesce(p_station,''),60), attempts=j.attempts+1
    from picked where j.id=picked.id
  returning j.*;
end;
$function$;

create or replace function public.print_jobs_finish_v1(p_id uuid, p_status text, p_error text default null)
 returns boolean language plpgsql security definer set search_path to ''
as $function$
begin
  if p_status not in ('done','failed') then return false; end if;
  update public.print_jobs_v1 set status=p_status, error=left(p_error,200), done_at=case when p_status='done' then now() else done_at end where id=p_id;
  return found;
end;
$function$;

revoke execute on function public.print_jobs_enqueue_v1(uuid, text) from public, anon, authenticated;
revoke execute on function public.print_jobs_claim_v1(text, integer) from public, anon, authenticated;
revoke execute on function public.print_jobs_finish_v1(uuid, text, text) from public, anon, authenticated;
grant execute on function public.print_jobs_enqueue_v1(uuid, text) to service_role;
grant execute on function public.print_jobs_claim_v1(text, integer) to service_role;
grant execute on function public.print_jobs_finish_v1(uuid, text, text) to service_role;

select cron.schedule('print-jobs-retention-v1', '47 5 * * *', $cron$delete from public.print_jobs_v1 where created_at < now() - interval '30 days'$cron$);
