-- Refresh the configured ISB field on a repeat import even if the Teamup version is unchanged.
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
    and e.baseline->'directory_isb' is not distinct from remote->'details'->'directory_isb') then return; end if;
  update public.calendar_events set details=coalesce(remote->'details',details),
    baseline=coalesce(remote->'details',baseline),version=coalesce(remote->>'version',version),
    recurring=coalesce((remote->>'recurring')::boolean,recurring),cancelled=(remote->>'cancelled')::boolean,
    revision=gen_random_uuid() where id=e.id;
end $$;

create function public.directory_isb(details jsonb, pattern text) returns text
language sql immutable set search_path=pg_catalog,public as $$
  with candidates as (
    select match[1] as value, false as labelled
    from regexp_matches(details->>'title', '(?<![[:alnum:]_])('||pattern||')(?![[:alnum:]_-])', 'gi') match
    union all
    select match[1], true
    from regexp_matches(details->>'title', '\mISB(?:[[:space:]]+(?:no[.]?|number))?[[:space:]:#-]+([[:alnum:]][[:alnum:]_-]*)', 'gi') match
  ), valid as (
    select value from candidates where length(value) between 1 and 64
      and value ~ '[[:digit:]]' and (labelled or value ~ '[[:alpha:]]')
      and value ~* ('^('||pattern||')$')
  )
  select case when details ? 'directory_isb' then
    case when jsonb_typeof(details->'directory_isb')='string'
      and details->>'directory_isb' ~* ('^('||pattern||')$')
      and details->>'directory_isb' ~ '[[:digit:]]' then details->>'directory_isb' else '' end
    else (select case count(distinct lower(value)) when 0 then null when 1 then min(value) else '' end from valid) end
$$;

-- Use the confirmed remote snapshot while a CRM edit is pending. Explicit CRM links
-- cover appointments whose titles omit the ISB. Conflicting identifiers stay in Calendar.
create function public.directory_events() returns table (
  isb text, client_id uuid, id uuid, calendar_id text, teamup_id text, visit_id uuid,
  details jsonb, cancelled boolean
)
language sql stable security definer set search_path=pg_catalog,public as $$
  with scoped as materialized (
    select e.*, coalesce(e.baseline,e.details) as confirmed
    from public.calendar_events e join public.calendar_connections k on k.id=e.calendar_id
    where k.enabled and public.calendar_access(k.id,false) and e.teamup_id is not null
      and exists(select 1 from jsonb_array_elements_text(coalesce(e.baseline,e.details)->'subcalendar_ids') s
        where s::integer=any(k.subcalendars))
  )
  select coalesce(matched.isb,linked.isb,x.isb),coalesce(matched.id,linked.id),
    e.id,e.calendar_id,e.teamup_id,e.visit_id,e.confirmed,e.cancelled
  from scoped e
  cross join lateral (select public.directory_isb(e.confirmed,
    (select isb_pattern from public.crm_settings)) as isb) x
  left join public.clients linked on linked.id=e.client_id
  left join public.clients matched on lower(matched.isb)=lower(x.isb)
  where public.employee_role_for_user() is not null
    and (linked.id is null or public.can_read_client(linked.id))
    and (matched.id is null or public.can_read_client(matched.id))
    and (
      (linked.id is null and nullif(x.isb,'') is not null)
      or (linked.id is not null and (lower(x.isb)=lower(linked.isb) or x.isb is null))
    )
$$;

create function public.client_directory() returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
  with events as materialized (select * from public.directory_events()),
  known as (
    select c.id,c.isb,c.name,c.address,c.stage,c.owner,c.next_action
    from public.clients c where public.can_read_client(c.id)
  ), imported as (
    select distinct on (lower(isb)) null::uuid as id,isb,''::text as name,coalesce(details->>'location','') as address,
      null::public.lead_stage as stage,null::uuid as owner,''::text as next_action
    from events where client_id is null
    order by lower(isb),cancelled,(coalesce(details->>'location','')<>'') desc,details->>'start_dt' desc,id
  ), appointments as (
    select lower(e.isb) as key,jsonb_build_object('id',e.id,'calendar_id',e.calendar_id,'teamup_id',e.teamup_id,
      'title',e.details->>'title','start',e.details->>'start_dt','all_day',e.details->'all_day',
      'location',e.details->>'location','employee',e.details->>'who','cancelled',e.cancelled,
      'inferred',original.client_id is null) as data
    from events e join public.calendar_events original on original.id=e.id
    union all
    select lower(c.isb),jsonb_build_object('id',v.id,'calendar_id',k.id,'teamup_id',v.teamup_id,
      'title',coalesce(v.remote_title,v.kind),'start',v.starts_at,'all_day',false,'location',v.address,
      'employee',coalesce(v.remote_engineer,p.name),'cancelled',v.status='Cancelled','inferred',false)
    from public.visits v join known c on c.id=v.client_id
    left join public.calendar_connections k on k.provider_id=v.teamup_calendar_id
    left join public.employees p on p.id=v.engineer
    where v.status in ('Scheduled','Cancelled') and v.sync_status='Synced'
      and (public.employee_role_for_user()<>'Engineer' or v.engineer=auth.uid())
      and (k.id is null or (k.enabled and public.calendar_access(k.id,false) and k.subcalendars && v.calendar_ids))
      and not exists(select 1 from public.calendar_events e where e.visit_id=v.id
        or (e.calendar_id=k.id and e.teamup_id=v.teamup_id))
  ), grouped as (
    select key,jsonb_agg(data order by data->>'start',data->>'id') as visits
    from appointments group by key
  )
  select jsonb_build_object(
    'calendars',coalesce((select jsonb_agg(jsonb_build_object('id',k.id,'name',k.name) order by k.name)
      from public.calendar_connections k where k.enabled and public.calendar_access(k.id,false)),'[]'),
    'cards',coalesce((select jsonb_agg(to_jsonb(c)||jsonb_build_object('visits',coalesce(g.visits,'[]')) order by lower(c.isb))
      from (select * from known union all select * from imported) c left join grouped g on g.key=lower(c.isb)),'[]'))
$$;

create function public.client_progress(target_isb text) returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
  with client as (
    select c.* from public.clients c where lower(c.isb)=lower(trim(target_isb)) and public.can_read_client(c.id)
  ), events as materialized (
    select * from public.directory_events() e where lower(e.isb)=lower(trim(target_isb))
  ), moments as (
    select a.created_at as date,a.actor,a.changes->'stage'->>'to' as stage,
      case when a.entity='clients' then 'Stage set to '||(a.changes->'stage'->>'to')
        when a.entity='proposals' then 'Proposal sent'
        when a.action='assessment submitted' then 'Assessment completed'
        else 'Visit rescheduled' end as label,
      case when a.entity='clients' then a.changes->'stage_note'->>'to'
        when a.entity='proposals' then a.changes->'notes'->>'to'
        when a.action='assessment submitted' and not exists(select 1 from public.activity newer
          where newer.entity_id=a.entity_id and newer.action='assessment submitted' and newer.id>a.id)
          then v.assessment->>'summary'
        when a.action<>'assessment submitted' then v.kind end as note,
      case when a.entity='visits' and a.action<>'assessment submitted' then a.changes->'starts_at'->>'to' end as visit_start
    from public.activity a join client c on c.id=a.client_id
    left join public.visits v on a.entity='visits' and v.id=a.entity_id
    left join public.calendar_connections k on k.provider_id=v.teamup_calendar_id
    where (a.entity='clients' and a.changes ? 'stage')
      or (a.entity='proposals' and a.changes->'status'->>'to'='Sent')
      or (v.id is not null and (public.employee_role_for_user()<>'Engineer' or v.engineer=auth.uid())
        and (k.id is null or (k.enabled and public.calendar_access(k.id,false) and k.subcalendars && v.calendar_ids))
      and (a.action='assessment submitted' or (a.action='update' and a.changes ? 'starts_at'
          and not exists(select 1 from public.calendar_events e where e.visit_id=v.id))))
    union all
    select h.created_at,coalesce(h.actor,editor.actor),null,'Visit rescheduled',e.details->>'title',h.current->'baseline'->>'start_dt'
    from events e join public.calendar_event_history h on h.event_id=e.id
    left join lateral (
      select r.actor from public.calendar_event_history r
      where h.actor is null and h.previous->>'sync_status'<>'Synced'
        and (h.previous->'details'->>'start_dt')::timestamptz=(h.current->'baseline'->>'start_dt')::timestamptz
        and r.event_id=h.event_id and r.id<h.id and r.actor is not null
        and r.current->>'sync_status'='Pending'
        and (r.current->'details'->>'start_dt')::timestamptz=(h.current->'baseline'->>'start_dt')::timestamptz
        and r.current->'baseline'->>'start_dt'=h.previous->'baseline'->>'start_dt'
      order by r.id desc limit 1
    ) editor on true
    where h.previous->'baseline'->>'start_dt' is not null
      and h.previous->'baseline'->>'start_dt' <> h.current->'baseline'->>'start_dt'
      and not exists(
        select 1 from (values(h.current),(h.previous)) as revision(event)
        where not exists(select 1 from public.calendar_connections k
          where k.id=revision.event->>'calendar_id' and k.enabled and public.calendar_access(k.id,false)
            and exists(select 1 from jsonb_array_elements_text(revision.event->'baseline'->'subcalendar_ids') s
              where s::integer=any(k.subcalendars))))
      and (h.previous->>'client_id' is null or public.can_read_client((h.previous->>'client_id')::uuid))
      and (h.current->>'client_id' is null or public.can_read_client((h.current->>'client_id')::uuid))
      and case when h.previous->>'client_id'=e.client_id::text and h.current->>'client_id'=e.client_id::text then true
        else lower(public.directory_isb(h.previous->'baseline',(select isb_pattern from public.crm_settings)))=lower(e.isb)
          and lower(public.directory_isb(h.current->'baseline',(select isb_pattern from public.crm_settings)))=lower(e.isb) end
  )
  select coalesce(jsonb_agg(jsonb_build_object('date',m.date,'employee',p.name,'stage',m.stage,
    'label',m.label,'note',m.note,'visit_start',m.visit_start)
    order by m.date desc,m.label),'[]')
  from moments m left join public.employees p on p.id=m.actor
$$;

create function public.set_client_progress(target uuid, stage public.lead_stage, note text) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare prior public.lead_stage;
begin
  if public.employee_role_for_user() is null or public.employee_role_for_user()='Engineer' then
    raise exception 'Pipeline access required' using errcode='42501';
  end if;
  if length(note)>500 then raise exception 'Stage notes have a 500 character limit' using errcode='23514'; end if;
  select c.stage into prior from public.clients c where c.id=target for update;
  if not found then raise exception 'Client unavailable'; end if;
  if prior=stage then return target; end if;
  perform public.set_client_stage(target,stage);
  if nullif(trim(note),'') is not null then
    update public.activity set changes=changes||jsonb_build_object('stage_note',jsonb_build_object('to',trim(note)))
    where id=(select max(a.id) from public.activity a where a.client_id=target and a.entity='clients' and a.changes ? 'stage');
  end if;
  return target;
end $$;

revoke execute on function public.directory_isb(jsonb,text),public.directory_events(),
  public.client_directory(),public.client_progress(text),public.set_client_progress(uuid,public.lead_stage,text)
  from public,anon,authenticated;
grant execute on function public.client_directory(),public.client_progress(text),
  public.set_client_progress(uuid,public.lead_stage,text) to authenticated;
