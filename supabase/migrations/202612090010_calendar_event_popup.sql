alter table public.files add column calendar_event_id uuid references public.calendar_events(id);
alter table public.files drop constraint file_has_record;
alter table public.files add constraint file_has_record check (client_id is not null or inquiry_id is not null or calendar_event_id is not null);
create index files_by_calendar_event on public.files(calendar_event_id) where calendar_event_id is not null;

create table public.calendar_event_comments (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.calendar_events(id),
  actor uuid not null references public.employees(id),
  body text not null check (length(trim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index calendar_event_comments_event on public.calendar_event_comments(event_id,created_at);
create index calendar_event_history_event on public.calendar_event_history(event_id,created_at desc);
alter table public.calendar_event_comments enable row level security;
revoke all on public.calendar_event_comments from public,anon,authenticated;

create table public.calendar_event_requests (
  actor uuid not null references public.employees(id),
  request_id uuid not null,
  event_id uuid references public.calendar_events(id),
  primary key(actor,request_id)
);
alter table public.calendar_event_requests enable row level security;
revoke all on public.calendar_event_requests from public,anon,authenticated;

create function public.calendar_event_access(target uuid, editing boolean) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select exists(select 1 from public.calendar_events e join public.calendar_connections c on c.id=e.calendar_id
    where e.id=target and public.employee_role_for_user() is not null and public.calendar_access(e.calendar_id,editing)
      and (not editing or (c.enabled and c.writes_enabled and not e.cancelled
        and (e.client_id is null or public.can_read_client(e.client_id)))))
$$;

alter policy file_read on public.files using (
  (available or uploader=auth.uid()) and (
    (client_id is not null and public.can_read_client(client_id)) or
    (client_id is null and inquiry_id is not null and public.employee_role_for_user()<>'Engineer') or
    (client_id is null and calendar_event_id is not null and public.calendar_event_access(calendar_event_id,false))
  )
);

do $$ begin
  if to_regclass('storage.objects') is not null then
    alter policy crm_upload on storage.objects with check (
      bucket_id='crm-files' and exists(select 1 from public.files f where f.object_key=objects.name
        and f.uploader=auth.uid() and not f.available
        and (f.calendar_event_id is null or public.calendar_event_access(f.calendar_event_id,true)))
    );
  end if;
end $$;

create function public.prepare_calendar_event_file(target uuid,file_name text,file_size integer) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare e public.calendar_events; file_id uuid:=gen_random_uuid();
begin
  select * into e from public.calendar_events where id=target for share;
  if not found or not public.calendar_event_access(target,true) then
    raise exception 'Calendar edit access required' using errcode='42501';
  end if;
  if file_name is null or length(trim(file_name)) not between 1 and 200 or file_name ~ '[[:cntrl:]]' then
    raise exception 'Enter a valid attachment name';
  end if;
  insert into public.files(id,client_id,calendar_event_id,uploader,name,object_key,size_bytes)
    values(file_id,e.client_id,e.id,auth.uid(),file_name,coalesce(e.client_id,e.id)::text||'/'||file_id::text,file_size);
  return file_id;
end $$;

create function public.keep_calendar_event_file_client() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if old.client_id is distinct from new.client_id and exists(select 1 from public.files where calendar_event_id=old.id) then
    raise exception 'The ISB link is fixed once this event has attachments.';
  end if;
  return new;
end $$;
create trigger keep_calendar_event_file_client before update of client_id on public.calendar_events
  for each row execute function public.keep_calendar_event_file_client();

create function public.add_calendar_event_comment(target uuid,content text) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if not public.calendar_event_access(target,true) then raise exception 'Calendar edit access required' using errcode='42501'; end if;
  insert into public.calendar_event_comments(event_id,actor,body) values(target,auth.uid(),trim(content));
end $$;

create function public.create_calendar_event_once(request uuid,input jsonb,allow_writes boolean) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare who uuid:=auth.uid(); target uuid;
begin
  if not allow_writes or public.employee_role_for_user() is null then
    raise exception 'Calendar edit access required' using errcode='42501';
  end if;
  insert into public.calendar_event_requests(actor,request_id) values(who,request) on conflict do nothing;
  select event_id into target from public.calendar_event_requests where actor=who and request_id=request for update;
  if target is null then
    target:=public.calendar_action('save',input-'id',allow_writes);
    update public.calendar_event_requests set event_id=target where actor=who and request_id=request;
  elsif not public.calendar_event_access(target,true) then
    raise exception 'Calendar edit access required' using errcode='42501';
  end if;
  return target;
end $$;

create function public.calendar_event_popup(target uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
  select jsonb_build_object(
    'event', case when e.client_id is null or public.can_read_client(e.client_id) then to_jsonb(e)
      else to_jsonb(e)-'client_id'-'visit_id' end,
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

revoke execute on function public.calendar_event_access(uuid,boolean),public.prepare_calendar_event_file(uuid,text,integer),
  public.add_calendar_event_comment(uuid,text),public.calendar_event_popup(uuid),public.keep_calendar_event_file_client(),
  public.create_calendar_event_once(uuid,jsonb,boolean)
  from public,anon,authenticated;
grant execute on function public.calendar_event_access(uuid,boolean),public.prepare_calendar_event_file(uuid,text,integer),
  public.add_calendar_event_comment(uuid,text),public.calendar_event_popup(uuid),public.create_calendar_event_once(uuid,jsonb,boolean) to authenticated;
