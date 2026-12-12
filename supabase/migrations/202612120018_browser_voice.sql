create table public.browser_call_intents (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees,
  destination text not null check (destination ~ '^\+63(9[0-9]{9}|[2-8][0-9]{7,9})$'),
  expires_at timestamptz not null default (now()+interval '2 minutes'),
  provider_call_sid text unique
);
create index browser_call_intents_expiry on public.browser_call_intents(expires_at);

alter table public.browser_call_intents enable row level security;
revoke all on public.browser_call_intents from public,anon,authenticated;

create function public.issue_browser_call(employee uuid, phone text) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare intent uuid;
begin
  delete from public.browser_call_intents where expires_at<=now();
  insert into public.browser_call_intents(employee_id,destination) values(employee,phone) returning id into intent;
  return intent;
end $$;

create function public.claim_browser_call(intent uuid, employee uuid, call_sid text) returns text
language sql security definer set search_path=pg_catalog,public as $$
  update public.browser_call_intents set provider_call_sid=call_sid
  where id=intent and employee_id=employee and expires_at>now()
    and (provider_call_sid is null or provider_call_sid=call_sid)
    and exists(select 1 from public.employees where id=employee and active)
  returning destination
$$;

revoke execute on function public.issue_browser_call(uuid,text),public.claim_browser_call(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.issue_browser_call(uuid,text),public.claim_browser_call(uuid,uuid,text) to service_role;
