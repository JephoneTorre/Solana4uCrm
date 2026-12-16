alter table public.calendar_events
  add column auto_incharge_title boolean not null default false;

create function public.set_residential_incharge_title_policy() returns trigger
language plpgsql set search_path=pg_catalog,public as $$
begin
  new.auto_incharge_title := new.calendar_id='residential' and new.teamup_id is null and new.sync_status='Pending';
  return new;
end $$;

create trigger set_residential_incharge_title_policy
  before insert on public.calendar_events
  for each row execute function public.set_residential_incharge_title_policy();

revoke execute on function public.set_residential_incharge_title_policy() from public,anon,authenticated;
