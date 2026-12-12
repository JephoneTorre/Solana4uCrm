create index calendar_change_scan_history on public.integration_jobs((payload->>'calendar_id'),created_at desc)
  where kind='calendar-scan' and payload ? 'changed_since';

create or replace function public.queue_calendar_scans(connection text default null) returns integer
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  c public.calendar_connections;
  today date := (now() at time zone 'Asia/Manila')::date;
  queued integer := 0;
  queued_full boolean;
  last_change public.integration_jobs;
  last_success timestamptz;
begin
  if (connection is not null or auth.uid() is not null) and public.employee_role_for_user() is distinct from 'Admin' then
    raise exception 'Administrator access required' using errcode='42501';
  end if;

  for c in select * from public.calendar_connections where enabled and (connection is null or id=connection)
    for update skip locked loop
    queued_full := (connection is not null or c.next_sync_at<=now()) and not exists(
      select 1 from public.integration_jobs where kind='calendar-scan' and state in ('Queued','Running')
        and payload->>'calendar_id'=c.id and payload ? 'first_day');

    if queued_full then
      insert into public.integration_jobs(kind,resource_id,payload)
        select 'calendar-scan',gen_random_uuid(),jsonb_build_object('calendar_id',c.id,'first_day',day::date,
          'last_day',least(day::date+6,today+c.future_days))
        from generate_series(today-c.past_days,today+c.future_days,interval '7 days') day;
      update public.calendar_connections set next_sync_at=now()+interval '30 minutes',sync_error=null where id=c.id;
      queued:=queued+1;
    end if;

    select * into last_change from public.integration_jobs where kind='calendar-scan' and payload ? 'changed_since'
      and payload->>'calendar_id'=c.id order by created_at desc,id desc limit 1;
    if last_change.state in ('Queued','Running') or
      (not queued_full and last_change.created_at>now()-interval '1 minute') then continue; end if;

    select max(created_at) into last_success from public.integration_jobs where kind='calendar-scan' and payload ? 'changed_since'
      and payload->>'calendar_id'=c.id and state='Done';
    -- Start just before the last successful job was queued to cover changes made while it was running.
    insert into public.integration_jobs(kind,resource_id,payload) values('calendar-scan',gen_random_uuid(),
      jsonb_build_object('calendar_id',c.id,'changed_since',floor(extract(epoch from greatest(
        coalesce(last_success-interval '15 seconds',coalesce(c.last_sync_at,now())-interval '1 day'),
        now()-interval '29 days')))::bigint));
  end loop;
  return queued;
end $$;

create or replace function public.claim_calendar_work() returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare j public.integration_jobs; today date := (now() at time zone 'Asia/Manila')::date;
begin
  if not pg_try_advisory_xact_lock(hashtext('mirror calendar worker')) then return null; end if;
  if exists(select 1 from public.integration_jobs where kind like 'calendar-%' and state='Running'
    and lease_until>now() and lease_token is not null) then return null; end if;

  with expired as (
    update public.integration_jobs set state='Error',error='Calendar worker lease expired after four attempts.',
      lease_token=null,lease_until=null
    where kind in ('calendar-scan','calendar-read') and attempts>=4 and state='Running'
      and (lease_until<=now() or lease_until is null or lease_token is null)
    returning payload->>'calendar_id' as connection,error
  )
  update public.calendar_connections c set sync_error=expired.error from expired where c.id=expired.connection;

  select * into j from public.integration_jobs where kind like 'calendar-%'
    and ((state='Queued' and run_after<=now()) or
      (state='Running' and (lease_until<=now() or lease_until is null or lease_token is null)))
    order by case kind when 'calendar-write' then 0 when 'calendar-read' then 1 else 2 end,
      case when payload ? 'changed_since' then 0
        when today::text between payload->>'first_day' and payload->>'last_day' then 1 else 2 end,
      created_at,id
    for update skip locked limit 1;
  if not found then return null; end if;
  update public.integration_jobs set state='Running',attempts=attempts+1,lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes'
    where id=j.id returning * into j;
  return to_jsonb(j)||jsonb_build_object('connection',(select to_jsonb(c) from public.calendar_connections c where c.id=j.payload->>'calendar_id'),
    'destination',(select to_jsonb(c) from public.calendar_connections c where c.id=j.payload->>'destination'),
    'event',(select to_jsonb(e) from public.calendar_events e where e.id=j.resource_id));
end $$;
