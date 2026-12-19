create function public.residential_done_events() returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',e.id,'calendar_id',e.calendar_id,'isb',coalesce(c.isb,x.isb,''),'sync_status',e.sync_status,
    'name',coalesce(c.name,public.directory_title_name(d.details,x.isb),d.details->>'title'),
    'details',jsonb_build_object('title',d.details->>'title','start_dt',d.details->>'start_dt',
      'all_day',d.details->'all_day','location',d.details->>'location'))
    order by d.details->>'start_dt' desc,e.id),'[]'::jsonb)
  from public.calendar_events e
  join public.calendar_connections k on k.id=e.calendar_id
  left join public.clients c on c.id=e.client_id
  cross join lateral (select coalesce(e.baseline,e.details) as details) d
  cross join lateral (select nullif(public.directory_isb(d.details,(select isb_pattern from public.crm_settings)),'') as isb) x
  where e.calendar_id='residential' and k.enabled and public.calendar_access(k.id,false)
    and e.teamup_id is not null and not e.cancelled
    and (e.client_id is null or public.can_read_client(e.client_id))
    and d.details->>'title' ilike '%done%'
    and exists(select 1 from jsonb_array_elements_text(d.details->'subcalendar_ids') s where s::integer=any(k.subcalendars))
$$;

revoke execute on function public.residential_done_events() from public,anon;
grant execute on function public.residential_done_events() to authenticated;
notify pgrst, 'reload schema';
