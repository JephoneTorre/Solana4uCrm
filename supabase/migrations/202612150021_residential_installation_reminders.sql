create function public.residential_installation_reminder_candidates() returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
  with visible as materialized (
    select e.id,e.calendar_id,e.client_id,e.sync_status,coalesce(e.baseline,e.details) as details
    from public.calendar_events e
    join public.calendar_connections k on k.id=e.calendar_id
    where k.enabled and e.calendar_id in ('residential','technical')
      and public.calendar_access('residential',false) and public.calendar_access('technical',false)
      and e.teamup_id is not null and not e.cancelled
      and (e.client_id is null or public.can_read_client(e.client_id))
      and (e.calendar_id='technical' or coalesce(e.baseline,e.details)->>'title' ilike '%done%')
      and exists(select 1 from jsonb_array_elements_text(coalesce(e.baseline,e.details)->'subcalendar_ids') s
        where s::integer=any(k.subcalendars))
  ), identified as materialized (
    select e.*,public.calendar_event_client_isb(e.client_id,e.details) as isb
    from visible e
  ), waiting as (
    select e.*
    from identified e
    where e.calendar_id='residential' and e.isb is not null
      and not exists(select 1 from identified i
        where i.calendar_id='technical' and public.field_isb_key(i.isb)=public.field_isb_key(e.isb))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',e.id,'calendar_id',e.calendar_id,'isb',e.isb,'sync_status',e.sync_status,
    'name',coalesce(c.name,public.directory_title_name(e.details,e.isb),e.details->>'title'),
    'details',jsonb_build_object('title',e.details->>'title','start_dt',e.details->>'start_dt',
      'all_day',e.details->'all_day','location',e.details->>'location')
  ) order by e.details->>'start_dt' desc,e.id),'[]'::jsonb)
  from waiting e left join public.clients c on c.id=e.client_id
$$;

revoke execute on function public.residential_installation_reminder_candidates() from public,anon,authenticated;
grant execute on function public.residential_installation_reminder_candidates() to authenticated;
