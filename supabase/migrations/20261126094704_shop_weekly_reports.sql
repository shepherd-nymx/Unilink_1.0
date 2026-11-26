create table public.shop_report_devices (
  shop_id uuid not null references public.shops(id) on delete cascade,
  token text not null check (length(token) between 10 and 2000),
  platform text not null check (platform in ('android', 'ios', 'web')),
  primary key (shop_id, token)
);

alter table public.shop_report_devices enable row level security;
revoke all on public.shop_report_devices from public, anon, authenticated;
grant select, insert, update, delete on public.shop_report_devices to authenticated, service_role;
create policy own_shop_report_devices on public.shop_report_devices
  for all to authenticated
  using (exists (select 1 from public.shops where id = shop_id and owner_id = (select auth.uid())))
  with check (exists (select 1 from public.shops where id = shop_id and owner_id = (select auth.uid())));

create table public.shop_weekly_reports (
  shop_id uuid not null references public.shops(id) on delete cascade,
  week_start date not null,
  email_attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  email_payload jsonb,
  email_sent_at timestamptz,
  email_provider_id text,
  push_attempted_at timestamptz,
  push_accepted integer,
  primary key (shop_id, week_start)
);

alter table public.shop_weekly_reports enable row level security;
revoke all on public.shop_weekly_reports from public, anon, authenticated;
grant select, insert, update, delete on public.shop_weekly_reports to service_role;

create index shop_orders_weekly_report_idx on public.shop_orders (shop_id, delivered_at)
  where status = 'delivered' and delivered_at is not null;

do $setup$
begin
  if not exists (select 1 from vault.secrets where name = 'unilink_shop_report_worker') then
    perform vault.create_secret(gen_random_uuid()::text || gen_random_uuid()::text, 'unilink_shop_report_worker');
  end if;
  if not exists (select 1 from vault.secrets where name = 'unilink_shop_report_vapid') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'unilink_shop_report_vapid');
  end if;
end;
$setup$;

create function public.shop_report_worker_secrets()
returns table (worker_secret text, vapid_seed text)
language sql stable security definer set search_path = ''
as $fn$
  select
    max(decrypted_secret) filter (where name = 'unilink_shop_report_worker'),
    max(decrypted_secret) filter (where name = 'unilink_shop_report_vapid')
  from vault.decrypted_secrets
  where name in ('unilink_shop_report_worker', 'unilink_shop_report_vapid');
$fn$;
revoke all on function public.shop_report_worker_secrets() from public, anon, authenticated;
grant execute on function public.shop_report_worker_secrets() to service_role;

create function public.claim_shop_weekly_reports()
returns setof public.shop_weekly_reports
language plpgsql set search_path = ''
as $fn$
declare
  local_now timestamp := timezone('Africa/Harare', now());
  this_monday date := date_trunc('week', local_now)::date;
  reporting_week date := this_monday - 7;
begin
  -- Process the last complete Monday–Sunday period, with a retry window
  -- shorter than Resend's 24-hour idempotency window.
  if local_now < this_monday + time '08:00' or local_now >= this_monday + time '23:59' then
    return;
  end if;

  insert into public.shop_weekly_reports (shop_id, week_start)
  select id, reporting_week
  from public.shops
  where status = 'active' and coalesce(approved_at, created_at) < (this_monday + time '08:00') at time zone 'Africa/Harare'
    and nullif(btrim(contact_email), '') is not null
  on conflict do nothing;

  return query
  with due as (
    select report.shop_id, report.week_start
    from public.shop_weekly_reports report
    join public.shops shop on shop.id = report.shop_id and shop.status = 'active'
    where report.week_start = reporting_week and report.email_sent_at is null
      and report.email_attempts < 5 and report.next_attempt_at <= now()
    order by report.next_attempt_at, report.shop_id
    limit 5
    for update of report skip locked
  )
  update public.shop_weekly_reports report
  set email_attempts = report.email_attempts + 1, next_attempt_at = now() + interval '20 minutes'
  from due
  where (report.shop_id, report.week_start) = (due.shop_id, due.week_start)
  returning report.*;
end;
$fn$;
revoke all on function public.claim_shop_weekly_reports() from public, anon, authenticated;
grant execute on function public.claim_shop_weekly_reports() to service_role;

select cron.schedule('unilink-shop-weekly-reports', '*/10 6-21 * * 1', $job$
  select net.http_post(
    url := 'https://yysnoiamfoveltvyjzgx.supabase.co/functions/v1/shop-weekly-reports',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-shop-report-secret',
      (select decrypted_secret from vault.decrypted_secrets where name = 'unilink_shop_report_worker')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$job$);
