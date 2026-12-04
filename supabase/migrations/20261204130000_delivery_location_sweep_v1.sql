-- Localizador do cliente em todo pedido novo do site.
-- A cada 5 minutos a função delivery-ops-v1 (action=location_sweep) olha os pedidos recentes que ainda não têm
-- localizador: procura no cadastro do cliente e nas conversas do mesmo celular; se não achar, pede o localizador ao
-- cliente uma única vez (location_auto) e, quando ele responde, agradece uma única vez (location_ack).
-- Quem grava location_auto / location_ack é a função (service_role); a chave primária (order_id, kind) garante que
-- cada pedido é cobrado e agradecido uma só vez, mesmo se dois ciclos se encontrarem.

alter table public.delivery_desk_events_v1 drop constraint if exists delivery_desk_events_v1_kind_check;
alter table public.delivery_desk_events_v1 add constraint delivery_desk_events_v1_kind_check
  check (kind in ('next_notice', 'thanks', 'location_request', 'location_auto', 'location_ack'));

do $$
begin
  if exists (select 1 from cron.job where jobname = 'delivery-location-sweep-v1') then
    perform cron.unschedule('delivery-location-sweep-v1');
  end if;
end
$$;

select cron.schedule('delivery-location-sweep-v1', '*/5 * * * *', $cron$
  select net.http_post(
    url := 'https://ssbesxgaijknwsjbsbcz.supabase.co/functions/v1/delivery-ops-v1?action=location_sweep',
    headers := jsonb_build_object('Content-Type','application/json','x-alert-key',(select decrypted_secret from vault.decrypted_secrets where name='order_alert_key_v1')),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  );
$cron$);
