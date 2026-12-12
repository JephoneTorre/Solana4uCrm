-- Teamup titles carry an explicit ISB_number_Client Name segment. This
-- convention is independent of the settings used to validate CRM intake.
create or replace function public.directory_isb(details jsonb, pattern text) returns text
language sql immutable set search_path=pg_catalog,public as $$
  with settings as (select coalesce(pattern,'ISB[-_][0-9]+') as format),
  candidates as (
    select match[1] as value
    from regexp_matches(details->>'title', '(?<![[:alnum:]])(ISB_[0-9]+)(?=_)', 'gi') match
    union all
    select match[1]
    from settings, regexp_matches(details->>'title',
      '(?<![[:alnum:]_])('||format||')(?![[:alnum:]_-])', 'gi') match
    where match[1] ~ '[[:alpha:]]'
    union all
    select match[1]
    from settings, regexp_matches(details->>'title',
      '\mISB(?:[[:space:]]+(?:no[.]?|number))?[[:space:]:#-]+([[:alnum:]][[:alnum:]_-]*)', 'gi') match
    where match[1] ~* ('^('||format||')$')
  ), valid as (
    select value from candidates where length(value) between 1 and 64 and value ~ '[[:digit:]]'
  )
  select case when details ? 'directory_isb' then
    case when jsonb_typeof(details->'directory_isb')='string'
      and details->>'directory_isb' ~* ('^('||(select format from settings)||')$')
      and details->>'directory_isb' ~ '[[:digit:]]' then details->>'directory_isb' else '' end
    else (select case count(distinct lower(value)) when 0 then null when 1 then min(value) else '' end from valid) end
$$;

create function public.directory_title_name(details jsonb, isb text) returns text
language sql immutable set search_path=pg_catalog,public as $$
  select min(name) from (
    select btrim(match[2], E' *\t\r\n') as name
    from regexp_matches(details->>'title', '(?<![[:alnum:]])(ISB_[0-9]+)_([^_\r\n]+)', 'gi') match
    where lower(match[1])=lower(isb)
  ) candidates
  where name ~ '[[:alpha:]]' and length(name)<=200
  having count(distinct lower(name))=1
$$;
revoke execute on function public.directory_title_name(jsonb,text) from public,anon,authenticated;

create or replace function public.client_directory() returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
  with events as materialized (select * from public.directory_events()),
  known as (
    select c.id,c.isb,c.name,c.address,c.stage,c.owner,c.next_action
    from public.clients c where public.can_read_client(c.id)
  ), imported as (
    select distinct on (lower(isb)) null::uuid as id,isb,coalesce(public.directory_title_name(details,isb),'') as name,coalesce(details->>'location','') as address,
      null::public.lead_stage as stage,null::uuid as owner,''::text as next_action
    from events where client_id is null
    order by lower(isb),(public.directory_title_name(details,isb) is null),cancelled,(coalesce(details->>'location','')<>'') desc,details->>'start_dt' desc,id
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
