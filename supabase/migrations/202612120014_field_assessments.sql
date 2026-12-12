insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('field-assessments','field-assessments',false,10485760,
  array['image/jpeg','image/png','image/webp','image/heic','image/heif'])
on conflict (id) do update set public=false,file_size_limit=excluded.file_size_limit,
  allowed_mime_types=excluded.allowed_mime_types;

create table public.field_assessments (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null unique references public.visits,
  client_id uuid not null references public.clients,
  engineer_id uuid not null references public.employees,
  engineer_name text not null,
  visit_kind text not null,
  description text not null check (length(trim(description)) between 1 and 4000),
  revision uuid not null default gen_random_uuid(),
  submitted_at timestamptz
);
create index field_assessment_client on public.field_assessments(client_id,submitted_at desc);

create table public.field_assessment_photos (
  assessment_id uuid not null references public.field_assessments,
  id uuid not null,
  caption text not null check (length(caption)<=500),
  mime text not null check (mime in ('image/jpeg','image/png','image/webp','image/heic','image/heif')),
  bytes integer not null check (bytes between 1 and 10485760),
  position integer not null check (position between 1 and 12),
  object_key text generated always as (assessment_id::text||'/'||id::text) stored unique,
  primary key (assessment_id,id)
);

-- Company mapping is separate from the existing Sync.com folder name.
create table public.field_drive_folders (
  client_id uuid primary key references public.clients,
  client_folder_id text not null unique check (client_folder_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  assessments_folder_id text unique check (assessments_folder_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  create_assessments_folder boolean not null default false
);

create table public.field_drive_jobs (
  assessment_id uuid primary key references public.field_assessments,
  state text not null default 'Pending' check (state in ('Pending','Running','Archived','Review')),
  attempts integer not null default 0,
  run_after timestamptz not null default now(),
  lease_until timestamptz,
  lease_token uuid,
  error text,
  checkpoint jsonb not null default '{}'
);
create index field_drive_ready on public.field_drive_jobs(run_after) where state in ('Pending','Running');

alter table public.field_assessments enable row level security;
alter table public.field_assessment_photos enable row level security;
alter table public.field_drive_folders enable row level security;
alter table public.field_drive_jobs enable row level security;
revoke all on public.field_assessments,public.field_assessment_photos,public.field_drive_folders,public.field_drive_jobs from public,anon,authenticated;
grant all on public.field_assessments,public.field_assessment_photos,public.field_drive_folders,public.field_drive_jobs to service_role;

create function public.field_visit_read(visit uuid, client uuid) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select public.can_read_client(client) and exists(
    select 1 from public.visits v where v.id=visit and v.client_id=client
      and (public.employee_role_for_user()<>'Engineer' or
        (v.engineer=auth.uid() and (v.status='Scheduled' or (v.status='Cancelled' and v.teamup_id is not null))))
  )
$$;

create function public.field_photo_access(object_name text, writing boolean) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select exists (
    select 1 from public.field_assessments a join public.field_assessment_photos p on p.assessment_id=a.id
    join public.visits v on v.id=a.visit_id and v.client_id=a.client_id
    where p.object_key=object_name
      and case when writing then a.submitted_at is null and a.engineer_id=auth.uid()
        and v.engineer=auth.uid() and v.status='Scheduled' and public.employee_role_for_user()='Engineer'
      else a.submitted_at is not null and public.field_visit_read(a.visit_id,a.client_id) end
  )
$$;

create policy field_photo_insert on storage.objects for insert to authenticated with check (
  bucket_id='field-assessments' and public.field_photo_access(name,true)
);
create policy field_photo_select on storage.objects for select to authenticated using (
  bucket_id='field-assessments' and public.field_photo_access(name,false)
);

create function public.field_assignments() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if public.employee_role_for_user() is distinct from 'Engineer' then
    raise exception 'An approved engineer account is required' using errcode='42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id',v.id,'client_name',c.name,'isb',c.isb,'kind',v.kind,
      'starts_at',v.starts_at,'ends_at',v.ends_at,'address',coalesce(nullif(v.address,''),c.address),
      'notes',v.notes,'submitted_at',a.submitted_at,'drive_status',case when a.submitted_at is not null then j.state end)
      order by v.starts_at)
    from public.visits v join public.clients c on c.id=v.client_id
    left join public.field_assessments a on a.visit_id=v.id
    left join public.field_drive_jobs j on j.assessment_id=a.id
    where v.engineer=auth.uid() and v.status='Scheduled'
  ),'[]'::jsonb);
end $$;

create function public.field_prepare(visit uuid, notes text, photos jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v public.visits; a public.field_assessments; item record;
begin
  select * into v from public.visits where id=visit for update;
  if v.id is null or v.engineer is distinct from auth.uid() or v.status<>'Scheduled'
    or public.employee_role_for_user() is distinct from 'Engineer' then
    raise exception 'You no longer have this visit assignment' using errcode='42501';
  end if;
  select * into a from public.field_assessments where visit_id=v.id for update;
  if a.submitted_at is not null then
    return jsonb_build_object('id',a.id,'submitted_at',a.submitted_at);
  end if;
  if notes is null or notes !~ '[^[:space:]]' or length(trim(notes)) not between 1 and 4000
    or jsonb_typeof(photos) is distinct from 'array' then
    raise exception 'Enter a description and add photos';
  end if;
  if jsonb_array_length(photos) not between 1 and 12 then
    raise exception 'Add between 1 and 12 photos';
  end if;
  if a.id is null then
    insert into public.field_assessments(visit_id,client_id,engineer_id,engineer_name,visit_kind,description)
    select v.id,v.client_id,e.id,e.name,v.kind,trim(notes) from public.employees e where e.id=v.engineer
    returning * into a;
  elsif a.engineer_id<>v.engineer or a.client_id<>v.client_id then
    -- A reassigned draft gets a new Storage namespace so its former photos cannot be reused.
    delete from public.field_assessment_photos where assessment_id=a.id;
    delete from public.field_assessments where id=a.id;
    insert into public.field_assessments(visit_id,client_id,engineer_id,engineer_name,visit_kind,description)
    select v.id,v.client_id,e.id,e.name,v.kind,trim(notes) from public.employees e where e.id=v.engineer
    returning * into a;
  else
    update public.field_assessments set description=trim(notes),revision=gen_random_uuid()
      where id=a.id returning * into a;
  end if;
  delete from public.field_assessment_photos where assessment_id=a.id;
  for item in select value,ordinality from jsonb_array_elements(photos) with ordinality loop
    insert into public.field_assessment_photos(assessment_id,id,caption,mime,bytes,position)
    values(a.id,(item.value->>'id')::uuid,coalesce(item.value->>'caption',''),item.value->>'mime',
      (item.value->>'bytes')::integer,item.ordinality);
  end loop;
  return jsonb_build_object('id',a.id,'revision',a.revision,'uploaded',coalesce((
    select jsonb_agg(p.id) from public.field_assessment_photos p join storage.objects o
      on o.bucket_id='field-assessments' and o.name=a.id::text||'/'||p.id::text
      and o.metadata->>'size'=p.bytes::text and o.metadata->>'mimetype'=p.mime
    where p.assessment_id=a.id
  ),'[]'::jsonb));
end $$;

create function public.field_finalize(visit uuid, submission uuid, draft_revision uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v public.visits; a public.field_assessments;
begin
  select * into v from public.visits where id=visit for update;
  if v.id is null or v.engineer is distinct from auth.uid() or v.status<>'Scheduled'
    or public.employee_role_for_user() is distinct from 'Engineer' then
    raise exception 'You no longer have this visit assignment' using errcode='42501';
  end if;
  select * into a from public.field_assessments where id=submission and visit_id=v.id for update;
  if a.id is null or a.client_id<>v.client_id or a.engineer_id<>v.engineer then
    raise exception 'This assessment draft is unavailable' using errcode='42501';
  end if;
  if a.submitted_at is not null then return jsonb_build_object('submitted_at',a.submitted_at); end if;
  if a.revision is distinct from draft_revision then raise exception 'The draft changed. Retry Save Assessment.'; end if;
  if exists (
    select 1 from public.field_assessment_photos p where p.assessment_id=a.id and not exists (
      select 1 from storage.objects o where o.bucket_id='field-assessments' and o.name=a.id::text||'/'||p.id::text
        and o.metadata->>'size'=p.bytes::text and o.metadata->>'mimetype'=p.mime
    )
  ) then raise exception 'Photo uploads are incomplete. Retry Save Assessment.'; end if;
  update public.field_assessments set submitted_at=clock_timestamp(),visit_kind=v.kind
    where id=a.id returning * into a;
  insert into public.field_drive_jobs(assessment_id) values(a.id);
  insert into public.activity(client_id,actor,entity,action,entity_id,changes)
    values(a.client_id,a.engineer_id,'visits','assessment submitted',v.id,jsonb_build_object('submission_id',a.id));
  return jsonb_build_object('submitted_at',a.submitted_at);
end $$;

create function public.field_client_assessments(client uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if not coalesce(public.can_read_client(client),false) then raise exception 'Client access required' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(row_data order by row_data->>'submitted_at' desc nulls last) from (
    select jsonb_build_object('id',a.id,'visit_id',v.id,'visit_kind',a.visit_kind,'starts_at',v.starts_at,
      'engineer',a.engineer_name,'submitted_at',a.submitted_at,'description',a.description,'drive_status',j.state,
      'drive_error',case when public.employee_role_for_user()='Admin' then j.error end,
      'drive_folder',case when j.state='Archived' then j.checkpoint->>'submission' end,
      'photos',coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'caption',p.caption,'mime',p.mime)
        order by p.position) from public.field_assessment_photos p where p.assessment_id=a.id),'[]')) as row_data
    from public.field_assessments a join public.visits v on v.id=a.visit_id
    join public.field_drive_jobs j on j.assessment_id=a.id
    where a.client_id=client and a.submitted_at is not null and public.field_visit_read(v.id,client)
    union all
    select jsonb_build_object('id',v.id,'visit_id',v.id,'visit_kind',v.kind,'starts_at',v.starts_at,
      'engineer',e.name,'submitted_at',coalesce(
        (select max(x.created_at)::text from public.activity x where x.entity='visits' and x.entity_id=v.id
          and x.action='assessment submitted' and not (x.changes ? 'submission_id')),
        v.assessment->>'observed_at'),
      'description',v.assessment->>'summary','photos','[]'::jsonb,'drive_status','Legacy')
    from public.visits v join public.employees e on e.id=v.engineer
    where v.client_id=client and v.assessment is not null and public.field_visit_read(v.id,client)
  ) visible),'[]'::jsonb);
end $$;

create function public.field_photo(assessment uuid, photo uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
  select jsonb_build_object('key',assessment::text||'/'||photo::text,'mime',p.mime)
    from public.field_assessment_photos p where p.assessment_id=assessment and p.id=photo
      and public.field_photo_access(assessment::text||'/'||photo::text,false)
$$;

create function public.field_drive_claim() returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare j public.field_drive_jobs;
begin
  -- Serialize the worker across n8n executions, including manual runs.
  if not pg_try_advisory_xact_lock(40721,14) then return null; end if;
  if exists(select 1 from public.field_drive_jobs where state='Running' and lease_until>now()) then return null; end if;
  select * into j from public.field_drive_jobs where (state='Pending' and run_after<=now())
    or (state='Running' and lease_until<=now()) order by run_after,assessment_id limit 1 for update skip locked;
  if j.assessment_id is null then return null; end if;
  update public.field_drive_jobs set state='Running',attempts=attempts+1,lease_until=now()+interval '10 min',
    lease_token=gen_random_uuid() where assessment_id=j.assessment_id returning * into j;
  return (select to_jsonb(j)||to_jsonb(a)||jsonb_build_object('isb',c.isb,'mapping',to_jsonb(m),
    'photos',(select jsonb_agg(to_jsonb(p) order by p.position) from public.field_assessment_photos p where p.assessment_id=a.id))
    from public.field_assessments a join public.clients c on c.id=a.client_id
    left join public.field_drive_folders m on m.client_id=c.id where a.id=j.assessment_id);
end $$;

create function public.field_drive_checkpoint(submission uuid, lease uuid, progress jsonb, collection text, needs_create boolean)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
declare j public.field_drive_jobs;
begin
  update public.field_drive_jobs set checkpoint=checkpoint||progress
    where assessment_id=submission and state='Running' and lease_token=lease and lease_until>now()
    returning * into j;
  if j.assessment_id is null then return false; end if;
  if collection is not null then
    update public.field_drive_folders m set assessments_folder_id=collection,create_assessments_folder=needs_create
      from public.field_assessments a where a.id=submission and m.client_id=a.client_id
        and (m.assessments_folder_id is null or m.assessments_folder_id=collection);
    if not found then raise exception 'Drive mapping changed during the job'; end if;
  end if;
  return true;
end $$;

create function public.field_drive_finish(submission uuid, lease uuid, outcome text, detail text)
returns boolean language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  update public.field_drive_jobs set state=case when outcome='Pending' and attempts>=8 then 'Review' else outcome end,
    error=left(detail,500),run_after=now()+make_interval(mins=>least(60,power(2,least(attempts,6))::int)),
    lease_token=null,lease_until=null
    where assessment_id=submission and state='Running' and lease_token=lease and lease_until>now()
      and outcome in ('Pending','Review','Archived');
  return found;
end $$;

create function public.field_drive_retry(submission uuid) returns boolean
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if public.employee_role_for_user() is distinct from 'Admin' then raise exception 'Administrator access required' using errcode='42501'; end if;
  update public.field_drive_jobs set state='Pending',error=null,attempts=0,run_after=now()
    where assessment_id=submission and state in ('Pending','Review');
  return found;
end $$;

revoke execute on function public.field_visit_read(uuid,uuid),public.field_photo_access(text,boolean),
  public.field_assignments(),public.field_prepare(uuid,text,jsonb),public.field_finalize(uuid,uuid,uuid),
  public.field_client_assessments(uuid),public.field_photo(uuid,uuid),public.field_drive_retry(uuid),
  public.field_drive_claim(),public.field_drive_checkpoint(uuid,uuid,jsonb,text,boolean),
  public.field_drive_finish(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.field_photo_access(text,boolean),public.field_assignments(),
  public.field_prepare(uuid,text,jsonb),public.field_finalize(uuid,uuid,uuid),public.field_client_assessments(uuid),
  public.field_photo(uuid,uuid),public.field_drive_retry(uuid) to authenticated;
grant execute on function public.field_drive_claim(),public.field_drive_checkpoint(uuid,uuid,jsonb,text,boolean),
  public.field_drive_finish(uuid,uuid,text,text) to service_role;

-- Keep the existing progress timeline and show each assessment's own notes.
create or replace function public.client_progress(target_isb text) returns jsonb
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
        when a.action='assessment submitted' and a.changes ? 'submission_id' then fa.description
        when a.action='assessment submitted' and not exists(select 1 from public.activity newer
          where newer.entity_id=a.entity_id and newer.action='assessment submitted'
            and not (newer.changes ? 'submission_id') and newer.id>a.id)
          then v.assessment->>'summary'
        when a.action<>'assessment submitted' then v.kind end as note,
      case when a.entity='visits' and a.action<>'assessment submitted' then a.changes->'starts_at'->>'to' end as visit_start
    from public.activity a join client c on c.id=a.client_id
    left join public.visits v on a.entity='visits' and v.id=a.entity_id
    left join public.field_assessments fa on fa.visit_id=v.id and fa.client_id=c.id
      and fa.submitted_at is not null and fa.id::text=a.changes->>'submission_id'
      and public.field_visit_read(v.id,c.id)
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
