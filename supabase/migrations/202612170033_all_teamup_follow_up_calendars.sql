alter function public.sync_teamup_follow_up(text,integer[]) rename to sync_residential_follow_up;
revoke execute on function public.sync_residential_follow_up(text,integer[]) from service_role;

create function public.sync_teamup_follow_up(connection_id text,follow_up_ids integer[]) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare advanced_ids uuid[];
begin
  if not exists(select 1 from public.calendar_connections where id=connection_id and enabled) then return; end if;
  insert into public.teamup_follow_up_subcalendars(connection,subcalendar_ids)
    values(connection_id,follow_up_ids)
    on conflict(connection) do update set subcalendar_ids=excluded.subcalendar_ids;
  if coalesce(cardinality(follow_up_ids),0)=0 then return; end if;

  with evidence as materialized (
    select e.client_id,public.field_isb_key(public.directory_isb(e.baseline,s.isb_pattern)) as isb
    from public.calendar_events e join public.calendar_connections k on k.id=e.calendar_id
    cross join public.crm_settings s
    where e.calendar_id=connection_id and k.enabled and not e.cancelled and e.teamup_id is not null
      and exists(select 1 from jsonb_array_elements_text(e.baseline->'subcalendar_ids') sub(id)
        where sub.id::integer=any(follow_up_ids) and sub.id::integer=any(k.subcalendars))
  ), advanced as (
    update public.clients c set stage='Proposal'
    where c.stage in ('Inquiry','Site Assessment')
      and exists(select 1 from evidence e where e.client_id=c.id or (e.client_id is null and e.isb<>''
        and e.isb=public.field_isb_key(c.isb)
        and not exists(select 1 from public.clients other where other.id<>c.id and public.field_isb_key(other.isb)=e.isb)))
      and not exists(select 1 from public.activity a where a.client_id=c.id and a.entity='clients'
        and a.changes->'stage'->>'from' in ('Proposal','Follow-up','Follow-up Visit','Contract Signing','Installation',
          'System Turnover','Net Metering','Project Complete','Closed Won','Closed Lost')
        and a.changes->'stage'->>'to' in ('Inquiry','Site Assessment'))
    returning c.id
  )
  select array_agg(id) into advanced_ids from advanced;

  update public.activity a set changes=a.changes||jsonb_build_object('stage_note',jsonb_build_object('to','Teamup · IS-FOLLOW UP CALL'))
  from unnest(advanced_ids) c(id) where a.id=(select max(h.id) from public.activity h
    where h.client_id=c.id and h.entity='clients' and h.changes ? 'stage');
end $$;

revoke execute on function public.sync_teamup_follow_up(text,integer[]) from public,anon,authenticated;
grant execute on function public.sync_teamup_follow_up(text,integer[]) to service_role;

notify pgrst, 'reload schema';
