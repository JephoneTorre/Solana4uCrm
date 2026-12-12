-- Client cards expose only the field inventory. Keep the visit assessment
-- workflow and its assignment checks separate from general client uploads.
revoke execute on function public.field_client_card(uuid) from authenticated;

create or replace function public.field_assignments() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if public.employee_role_for_user() is distinct from 'Engineer' then
    raise exception 'An approved engineer account is required' using errcode='42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id',v.id,'client_name',c.name,'isb',c.isb,'kind',v.kind,
      'starts_at',v.starts_at,'ends_at',v.ends_at,'address',coalesce(nullif(v.address,''),c.address),
      'notes','','submitted_at',a.submitted_at,'drive_status',case when a.submitted_at is not null then j.state end)
      order by v.starts_at)
    from public.visits v join public.clients c on c.id=v.client_id
    left join public.field_assessments a on a.visit_id=v.id
    left join public.field_drive_jobs j on j.assessment_id=a.id
    where v.engineer=auth.uid() and v.status='Scheduled'
  ),'[]'::jsonb);
end $$;

create function public.field_isb_key(isb text) returns text
language sql immutable set search_path=pg_catalog,public as $$
  select regexp_replace(lower(trim(isb)),'^isb[ _-]+([0-9]+)$','isb-\1')
$$;

create function public.field_directory_events() returns table(
  event_id uuid, client_id uuid, isb text, name text, address text, starts text, all_day boolean, visit_id uuid
)
language sql stable security definer set search_path=pg_catalog,public as $$
  with events as (
    select e.*,coalesce(e.baseline,e.details) as event
    from public.calendar_events e join public.calendar_connections k on k.id=e.calendar_id
    where k.enabled and public.calendar_access(k.id,false) and e.teamup_id is not null and not e.cancelled
      and exists(select 1 from jsonb_array_elements_text(coalesce(e.baseline,e.details)->'subcalendar_ids') s
        where s::integer=any(k.subcalendars))
  )
  select e.id,coalesce(linked.id,matched.id),coalesce(linked.isb,matched.isb,x.isb),
    coalesce(linked.name,matched.name,public.directory_title_name(
      jsonb_build_object('title',regexp_replace(e.event->>'title',
        '(ISB_[0-9]+_[^*\r\n]+)[*]{2}.*$','\1','i')),x.isb),'Client name pending'),
    coalesce(e.event->>'location',''),e.event->>'start_dt',e.event->'all_day'='true'::jsonb,e.visit_id
  from events e
  cross join lateral (select public.directory_isb(e.event,(select isb_pattern from public.crm_settings)) as isb) x
  left join public.clients linked on linked.id=e.client_id
  left join lateral (
    select c.id,c.isb,c.name,count(*) over() as matches
    from public.clients c where public.field_isb_key(c.isb)=public.field_isb_key(x.isb)
    order by c.id limit 1
  ) matched on matched.matches=1 and linked.id is null
  where (linked.id is null and nullif(x.isb,'') is not null)
    or (linked.id is not null and (x.isb is null or public.field_isb_key(x.isb)=public.field_isb_key(linked.isb)))
$$;

create function public.field_client_directory() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if public.employee_role_for_user() is null then raise exception 'Employee access required' using errcode='42501'; end if;
  with events as materialized (select * from public.field_directory_events()),
  dates as (
    select e.client_id,e.event_id,e.address,e.starts,coalesce(e.all_day,false) as all_day
    from events e where e.client_id is not null
    union all
    select v.client_id,null::uuid,v.address,to_char(v.starts_at at time zone 'Asia/Manila','YYYY-MM-DD"T"HH24:MI:SS')||'+08:00',false
    from public.visits v where v.status='Scheduled' and not exists(select 1 from events e where e.visit_id=v.id)
  ), recent as (
    select distinct on (client_id) client_id,address,starts,all_day from dates
    order by client_id,
      case when left(starts,10)>=(now() at time zone 'Asia/Manila')::date::text then starts end nulls last,
      starts desc nulls last,event_id
  ), imported as (
    select distinct on (public.field_isb_key(isb)) event_id,isb,name,address,starts,coalesce(all_day,false) as all_day
    from events where client_id is null
    order by public.field_isb_key(isb),
      case when left(starts,10)>=(now() at time zone 'Asia/Manila')::date::text then starts end nulls last,
      starts desc nulls last,event_id
  ), cards as (
    select c.id as client_id,null::uuid as event_id,c.isb,c.name,
      coalesce(nullif(r.address,''),c.address) as address,r.starts,coalesce(r.all_day,false) as all_day
    from public.clients c left join recent r on r.client_id=c.id
    union all
    select null,event_id,isb,name,address,starts,all_day from imported
  )
  select coalesce(jsonb_agg(to_jsonb(cards) order by lower(name),isb,client_id,event_id),'[]'::jsonb) into result from cards;
  return result;
end $$;

alter table public.files add column field_card_upload boolean not null default false;

create function public.field_card_can_upload(object_name text) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select public.employee_role_for_user() is not null and exists(
    select 1 from public.files f where f.object_key=object_name and f.field_card_upload and not f.available
      and f.uploader=auth.uid() and (f.calendar_event_id is null or public.calendar_event_access(f.calendar_event_id,false))
  )
$$;
create policy field_card_file_insert on storage.objects for insert to authenticated with check (
  bucket_id='crm-files' and public.field_card_can_upload(name)
);

create function public.field_card_file_prepare(
  request_id uuid, target_client uuid, target_event uuid, file_name text, file_size integer
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare f public.files; c_id uuid; e_id uuid;
begin
  if public.employee_role_for_user() is null then raise exception 'Employee access required' using errcode='42501'; end if;
  if request_id is null or (target_client is null)=(target_event is null)
    or file_name is null or length(trim(file_name)) not between 1 and 200 or file_name ~ '[[:cntrl:]]'
    or file_size is null or file_size not between 1 and 26214400 then
    raise exception 'Choose a valid file up to 25 MB';
  end if;
  if target_client is not null then
    select id into c_id from public.clients where id=target_client for key share;
    if c_id is null then raise exception 'Client card unavailable' using errcode='42501'; end if;
  else
    perform 1 from public.calendar_events where id=target_event for share;
    select event_id,client_id into e_id,c_id from public.field_directory_events() where event_id=target_event;
    if e_id is null then raise exception 'Teamup client card unavailable' using errcode='42501'; end if;
  end if;
  insert into public.files(id,client_id,calendar_event_id,uploader,name,object_key,size_bytes,field_card_upload)
  values(request_id,c_id,e_id,auth.uid(),trim(file_name),coalesce(c_id,e_id)::text||'/'||request_id,file_size,true)
  on conflict (id) do nothing;
  select * into f from public.files where id=request_id and field_card_upload and uploader=auth.uid();
  if f.id is null or f.client_id is distinct from c_id or f.calendar_event_id is distinct from e_id
    or f.name<>trim(file_name) or f.size_bytes<>file_size then
    raise exception 'Upload reference does not match' using errcode='42501';
  end if;
  return jsonb_build_object('key',f.object_key,'available',f.available,
    'uploaded',exists(select 1 from storage.objects o where o.bucket_id='crm-files'
      and o.name=f.object_key and o.metadata->>'size'=f.size_bytes::text));
end $$;

create function public.field_card_file_complete(request_id uuid) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare f public.files;
begin
  if public.employee_role_for_user() is null then raise exception 'Employee access required' using errcode='42501'; end if;
  select * into f from public.files where id=request_id and field_card_upload and uploader=auth.uid() for update;
  if f.id is null or (f.calendar_event_id is not null and not public.calendar_event_access(f.calendar_event_id,false)) then
    raise exception 'Upload unavailable' using errcode='42501';
  end if;
  if f.available then return f.id; end if;
  if not exists(select 1 from storage.objects o where o.bucket_id='crm-files' and o.name=f.object_key
    and o.metadata->>'size'=f.size_bytes::text) then raise exception 'File has not reached private storage'; end if;
  return public.finalize_file(f.id,auth.uid());
end $$;

create or replace function public.keep_calendar_event_file_client() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if old.client_id is distinct from new.client_id and exists (
    select 1 from public.files f where f.calendar_event_id=old.id and (
      not f.field_card_upload or old.client_id is not null or new.client_id is null
      or (f.client_id is not null and f.client_id<>new.client_id)
      or not exists (
        select 1 from public.clients c where c.id=new.client_id
          and public.field_isb_key(c.isb)=public.field_isb_key(public.directory_isb(
            coalesce(old.baseline,old.details),(select isb_pattern from public.crm_settings)
          ))
      )
    )
  ) then
    raise exception 'The ISB link is fixed once this event has attachments.';
  end if;
  return new;
end $$;

create function public.field_link_event_uploads() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if old.client_id is null and new.client_id is not null then
    with moved as (
      update public.files set client_id=new.client_id
      where calendar_event_id=new.id and client_id is null and field_card_upload
      returning id,available
    )
    insert into public.integration_jobs(kind,resource_id)
      select 'archive',id from moved where available;
  end if;
  return new;
end $$;
create trigger field_link_event_uploads after update of client_id on public.calendar_events
  for each row execute function public.field_link_event_uploads();

revoke execute on function public.field_isb_key(text),public.field_directory_events(),public.field_client_directory(),
  public.field_card_can_upload(text),public.field_card_file_prepare(uuid,uuid,uuid,text,integer),
  public.field_card_file_complete(uuid),public.field_link_event_uploads()
  from public,anon,authenticated;
grant execute on function public.field_client_directory(),public.field_card_can_upload(text),
  public.field_card_file_prepare(uuid,uuid,uuid,text,integer),public.field_card_file_complete(uuid) to authenticated;
