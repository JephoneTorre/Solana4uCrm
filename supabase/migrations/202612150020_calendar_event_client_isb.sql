create function public.calendar_event_client_isb(linked_client uuid, details jsonb) returns text
language sql stable set search_path=pg_catalog,public as $$
  with inferred as (
    select nullif(public.directory_isb(details,(select isb_pattern from public.crm_settings)),'') as isb
    where linked_client is null
  )
  select c.isb from public.clients c
  where c.id=linked_client and public.can_read_client(c.id)
  union all
  select coalesce(c.isb,inferred.isb) from inferred
  left join public.clients c on lower(c.isb)=lower(inferred.isb)
  where c.id is null or public.can_read_client(c.id)
$$;

revoke execute on function public.calendar_event_client_isb(uuid,jsonb) from public,anon,authenticated;

create or replace function public.calendar_event_popup(target uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
  select jsonb_build_object(
    'event', case when e.client_id is null or public.can_read_client(e.client_id) then to_jsonb(e)
      else to_jsonb(e)-'client_id'-'visit_id' end,
    'client_isb',public.calendar_event_client_isb(e.client_id,coalesce(e.baseline,e.details)),
    'connection', jsonb_build_object('id',c.id,'name',c.name,'enabled',c.enabled,'staff_url',c.staff_url,
      'subcalendars',c.subcalendars,'writes_enabled',c.writes_enabled,
      'can_edit',public.calendar_event_access(e.id,true)),
    'created_at',(select min(h.created_at) from public.calendar_event_history h where h.event_id=e.id),
    'updated_at',(select max(h.created_at) from public.calendar_event_history h where h.event_id=e.id),
    'history',coalesce((select jsonb_agg(to_jsonb(history) order by history.created_at desc) from (
      select h.id,h.action,h.created_at,actor.name as actor,
        h.previous->'details'->>'start_dt' as previous_start,h.current->'details'->>'start_dt' as current_start,
        h.previous->>'sync_status' as previous_status,h.current->>'sync_status' as current_status,
        array(select detail.key from jsonb_each(h.current->'details') detail
          where h.previous->'details'->detail.key is distinct from detail.value order by detail.key) as changed_fields
        from public.calendar_event_history h left join public.employees actor on actor.id=h.actor
        where h.event_id=e.id order by h.created_at desc,h.id desc limit 50
      ) history),'[]'::jsonb),
    'comments',coalesce((select jsonb_agg(to_jsonb(comment) order by comment.created_at) from (
      select n.id,n.body,n.created_at,actor.name as actor from public.calendar_event_comments n
        join public.employees actor on actor.id=n.actor where n.event_id=e.id
        and (e.client_id is null or public.can_read_client(e.client_id))
        order by n.created_at desc,n.id desc limit 100
      ) comment),'[]'::jsonb),
    'files',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'name',f.name,'archive_status',f.archive_status,
      'client_linked',f.client_id is not null) order by f.created_at,f.id) from public.files f
      where f.calendar_event_id=e.id and f.available and (f.client_id is null or public.can_read_client(f.client_id))),'[]'::jsonb)
  ) from public.calendar_events e join public.calendar_connections c on c.id=e.calendar_id
  where e.id=target and public.calendar_event_access(e.id,false)
$$;
