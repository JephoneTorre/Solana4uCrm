create function public.claim_calendar_create(target uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare j public.integration_jobs;
begin
  if not pg_try_advisory_xact_lock(hashtext('mirror calendar worker')) then return null; end if;
  if exists(select 1 from public.integration_jobs where kind like 'calendar-%' and state='Running'
    and lease_until>now() and lease_token is not null) then return null; end if;

  update public.integration_jobs
  set state='Running',attempts=attempts+1,lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes'
  where kind='calendar-write' and resource_id=target and state='Queued' and run_after<=now()
    and payload->>'operation'='create'
  returning * into j;
  if not found then return null; end if;

  return to_jsonb(j)||jsonb_build_object(
    'connection',(select to_jsonb(c) from public.calendar_connections c where c.id=j.payload->>'calendar_id'),
    'destination',(select to_jsonb(c) from public.calendar_connections c where c.id=j.payload->>'destination'),
    'event',(select to_jsonb(e) from public.calendar_events e where e.id=j.resource_id));
end $$;

revoke execute on function public.claim_calendar_create(uuid) from public,anon,authenticated;
grant execute on function public.claim_calendar_create(uuid) to service_role;
