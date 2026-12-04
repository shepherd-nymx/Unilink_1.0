-- Driver applications store their WhatsApp number outside the public driver directory.
create table identity_private.driver_application_contacts (
  driver_id uuid primary key references public.drivers(id) on delete cascade,
  whatsapp_number text not null check (whatsapp_number ~ '^[+][1-9][0-9]{6,14}$')
);
alter table identity_private.driver_application_contacts enable row level security;
revoke all on identity_private.driver_application_contacts from public, anon, authenticated;

create function identity_private.complete_driver_identity_profile(
  p_full_name text, p_phone text, p_address text, p_national_id text,
  p_photo_path text, p_university_id uuid, p_custom_location text, p_delivery_type text,
  p_vehicle_type text, p_vehicle_registration text, p_terms_version text,
  p_accept_terms boolean, p_whatsapp_number text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  profile jsonb;
  whatsapp text;
begin
  -- Reuse the existing proof and registration lock so retries cannot overwrite contact details.
  perform identity_private.driver_identity_profile();
  perform pg_advisory_xact_lock(hashtextextended('driver-auth:' || auth.uid()::text, 0));
  profile := identity_private.driver_identity_profile();
  if profile is not null then
    return profile;
  end if;

  whatsapp := regexp_replace(coalesce(p_whatsapp_number, ''), '[[:space:]()-]', '', 'g');
  if whatsapp !~ '^[+][1-9][0-9]{6,14}$' then
    raise exception 'Enter your WhatsApp number with a country code, for example +263771234567.';
  end if;

  profile := identity_private.complete_driver_identity_profile(
    p_full_name, p_phone, p_address, p_national_id, p_photo_path, p_university_id,
    p_custom_location, p_delivery_type, p_vehicle_type, p_vehicle_registration,
    p_terms_version, p_accept_terms
  );
  insert into identity_private.driver_application_contacts (driver_id, whatsapp_number)
    values ((profile->>'id')::uuid, whatsapp);
  return profile;
end;
$$;
revoke all on function identity_private.complete_driver_identity_profile(text,text,text,text,text,uuid,text,text,text,text,text,boolean,text) from public, anon;
grant execute on function identity_private.complete_driver_identity_profile(text,text,text,text,text,uuid,text,text,text,text,text,boolean,text) to authenticated;

-- The legacy overload remains available to clients released before the WhatsApp field.
create function public.complete_driver_identity_profile(
  p_full_name text, p_phone text, p_address text, p_national_id text,
  p_photo_path text, p_university_id uuid, p_custom_location text, p_delivery_type text,
  p_vehicle_type text, p_vehicle_registration text, p_terms_version text,
  p_accept_terms boolean, p_whatsapp_number text
)
returns jsonb language sql security invoker set search_path = '' as $$
  select identity_private.complete_driver_identity_profile($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13);
$$;
revoke all on function public.complete_driver_identity_profile(text,text,text,text,text,uuid,text,text,text,text,text,boolean,text) from public, anon;
grant execute on function public.complete_driver_identity_profile(text,text,text,text,text,uuid,text,text,text,text,text,boolean,text) to authenticated;

create schema admin_private;
revoke all on schema admin_private from public;
grant usage on schema admin_private to anon, authenticated;

create table admin_private.driver_contact_sessions (
  token_hash bytea primary key,
  admin_id uuid not null references public.admins(id) on delete cascade,
  expires_at timestamptz not null
);
create index driver_contact_sessions_admin_id_idx on admin_private.driver_contact_sessions (admin_id);
alter table admin_private.driver_contact_sessions enable row level security;
revoke all on admin_private.driver_contact_sessions from public, anon, authenticated;

create function admin_private.sign_in_for_driver_contacts(p_username text, p_password text)
returns table (id uuid, username text, contact_token text)
language plpgsql security definer set search_path = '' as $$
declare
  admin_record record;
  token text;
begin
  select * into admin_record from public.verify_admin_login(p_username, p_password);
  if not found then
    return;
  end if;

  token := gen_random_uuid()::text || gen_random_uuid()::text;
  delete from admin_private.driver_contact_sessions s
    where s.admin_id = admin_record.id and s.expires_at <= now();
  insert into admin_private.driver_contact_sessions (token_hash, admin_id, expires_at)
    values (sha256(convert_to(token, 'UTF8')), admin_record.id, now() + interval '8 hours');
  return query select admin_record.id, admin_record.username, token;
end;
$$;

create function admin_private.driver_application_whatsapp(p_token text, p_driver_ids uuid[])
returns table (driver_id uuid, whatsapp_number text)
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (
    select 1 from admin_private.driver_contact_sessions s
    where s.token_hash = sha256(convert_to(p_token, 'UTF8')) and s.expires_at > now()
  ) then
    raise exception 'Admin sign-in required.' using errcode = '42501';
  end if;

  return query
    select c.driver_id, c.whatsapp_number
    from identity_private.driver_application_contacts c
    where c.driver_id = any(p_driver_ids);
end;
$$;

create function admin_private.sign_out_of_driver_contacts(p_token text)
returns void language sql security definer set search_path = '' as $$
  delete from admin_private.driver_contact_sessions s
    where s.token_hash = sha256(convert_to(p_token, 'UTF8'));
$$;

create function public.sign_in_for_driver_contacts(p_username text, p_password text)
returns table (id uuid, username text, contact_token text)
language sql security invoker set search_path = '' as $$
  select * from admin_private.sign_in_for_driver_contacts($1, $2);
$$;

create function public.driver_application_whatsapp(p_token text, p_driver_ids uuid[])
returns table (driver_id uuid, whatsapp_number text)
language sql security invoker set search_path = '' as $$
  select * from admin_private.driver_application_whatsapp($1, $2);
$$;

create function public.sign_out_of_driver_contacts(p_token text)
returns void language sql security invoker set search_path = '' as $$
  select admin_private.sign_out_of_driver_contacts($1);
$$;

revoke all on function admin_private.sign_in_for_driver_contacts(text,text),
  admin_private.driver_application_whatsapp(text,uuid[]), admin_private.sign_out_of_driver_contacts(text),
  public.sign_in_for_driver_contacts(text,text), public.driver_application_whatsapp(text,uuid[]),
  public.sign_out_of_driver_contacts(text) from public;
grant execute on function admin_private.sign_in_for_driver_contacts(text,text),
  admin_private.driver_application_whatsapp(text,uuid[]), admin_private.sign_out_of_driver_contacts(text),
  public.sign_in_for_driver_contacts(text,text), public.driver_application_whatsapp(text,uuid[]),
  public.sign_out_of_driver_contacts(text) to anon, authenticated;
