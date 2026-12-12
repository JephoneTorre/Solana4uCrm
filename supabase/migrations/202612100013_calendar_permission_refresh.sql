-- Teamup can expose different event details for the same version when link permissions change.
create or replace function public.merge_calendar_event(connection text,remote jsonb) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare e public.calendar_events; legacy public.visits; external_id text := remote->>'id'; marker text := remote->>'remote_id'; 
begin
  if not exists(select 1 from public.calendar_connections where id=connection and enabled)
     or exists(select 1 from public.calendar_event_retired r where r.calendar_id=connection and r.teamup_id=external_id) then return; end if;
  select * into e from public.calendar_events where calendar_id=connection and teamup_id=external_id for update;
  if e.id is null then
    if remote->>'cancelled'='true' or remote->>'known_only'='true' then return; end if;
    -- A create or move can be visible to Teamup before its HTTP response reaches the worker.
    if marker is not null and exists(select 1 from public.integration_jobs j
      where j.kind='calendar-write' and j.state in ('Queued','Running','Error')
        and j.payload->>'destination'=connection and marker=('s4u-event-'||j.resource_id||'-'||j.id)) then return; end if;
    select v.* into legacy from public.visits v join public.calendar_connections c on c.provider_id=v.teamup_calendar_id
      where c.id=connection and v.teamup_id=external_id for update of v;
    if legacy.id is not null and legacy.sync_status<>'Synced' then return; end if;
    insert into public.calendar_events(calendar_id,teamup_id,version,client_id,visit_id,details,baseline,recurring,sync_status)
      values(connection,external_id,remote->>'version',legacy.client_id,legacy.id,remote->'details',remote->'details',
        (remote->>'recurring')::boolean,'Synced');
    return;
  end if;
  if e.sync_status<>'Synced' or (e.version is not distinct from (remote->>'version')
    and e.cancelled=(remote->>'cancelled')::boolean
    and e.baseline is not distinct from coalesce(remote->'details',e.baseline)
    and e.recurring=coalesce((remote->>'recurring')::boolean,e.recurring)) then return; end if;
  update public.calendar_events set details=coalesce(remote->'details',details),
    baseline=coalesce(remote->'details',baseline),version=coalesce(remote->>'version',version),
    recurring=coalesce((remote->>'recurring')::boolean,recurring),cancelled=(remote->>'cancelled')::boolean,
    revision=gen_random_uuid() where id=e.id;
end $$;

-- The local demo checks this marker before upgrading an existing database.
create function public.calendar_permission_refresh_installed() returns boolean
language sql immutable set search_path=pg_catalog,public as $$ select true $$;
revoke execute on function public.calendar_permission_refresh_installed() from public,anon,authenticated;
