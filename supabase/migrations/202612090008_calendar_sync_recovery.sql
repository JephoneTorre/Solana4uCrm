create function public.calendar_sync_activity() returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
  select coalesce(jsonb_object_agg(c.id, jsonb_build_object(
    'pending', jobs.pending,
    'running', jobs.running,
    'oldest', jobs.oldest,
    'retry_error', jobs.retry_error
  )), '{}'::jsonb)
  from public.calendar_connections c
  cross join lateral (
    select count(*) as pending,
      count(*) filter (where state='Running' and lease_until>now() and lease_token is not null) as running,
      min(created_at) as oldest,
      max(error) as retry_error
    from public.integration_jobs
    where kind='calendar-scan' and payload->>'calendar_id'=c.id and state in ('Queued','Running')
  ) jobs
  where public.employee_role_for_user()='Admin' and c.enabled and jobs.pending>0
$$;

revoke execute on function public.calendar_sync_activity() from public,anon,authenticated;
grant execute on function public.calendar_sync_activity() to authenticated;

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
      case when today::text between payload->>'first_day' and payload->>'last_day' then 0 else 1 end,
      created_at,id
    for update skip locked limit 1;
  if not found then return null; end if;
  update public.integration_jobs set state='Running',attempts=attempts+1,lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes'
    where id=j.id returning * into j;
  return to_jsonb(j)||jsonb_build_object('connection',(select to_jsonb(c) from public.calendar_connections c where c.id=j.payload->>'calendar_id'),
    'destination',(select to_jsonb(c) from public.calendar_connections c where c.id=j.payload->>'destination'),
    'event',(select to_jsonb(e) from public.calendar_events e where e.id=j.resource_id));
end $$;
