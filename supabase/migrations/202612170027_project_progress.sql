alter table public.employees add column field_engineer boolean not null default false;

create function public.set_field_engineer(target uuid,enabled boolean) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if public.employee_role_for_user() is distinct from 'Admin' then
    raise exception 'Administrator access required.' using errcode='42501';
  end if;
  update public.employees set field_engineer=enabled where id=target and active and role<>'Engineer';
  if not found then raise exception 'Select an active office employee.'; end if;
  return target;
end $$;

create function public.can_submit_field_assessment() returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select public.employee_role_for_user() is not null and exists (
    select 1 from public.employees where id=auth.uid() and (role='Engineer' or field_engineer)
  )
$$;

revoke execute on function public.set_field_engineer(uuid,boolean),public.can_submit_field_assessment() from public,anon,authenticated;
grant execute on function public.set_field_engineer(uuid,boolean) to authenticated;

-- Assignments made from Project progress are CRM visits without a Teamup destination.
alter table public.visits drop constraint visits_calendar_ids_check;
alter table public.visits add constraint visits_calendar_ids_check check (
  cardinality(calendar_ids)>0 or (kind='Site Assessment' and teamup_id is null and sync_status='Not scheduled')
);
create unique index project_site_assessment_visit on public.visits(client_id)
  where cardinality(calendar_ids)=0 and status='Scheduled';

alter function public.project_workflow(text,jsonb) rename to project_workflow_before_progress_changes;
revoke execute on function public.project_workflow_before_progress_changes(text,jsonb) from public,anon,authenticated;

create function public.project_workflow(op text,input jsonb) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  target uuid := (input->>'client_id')::uuid;
  actor_role public.employee_role := public.employee_role_for_user();
  c public.clients;
  visit public.visits;
  assessor uuid;
  visit_start timestamptz;
  visit_end timestamptz;
  site text;
  stage_order text[] := array['Inquiry','Site Assessment','Proposal','Contract Signing','Installation',
    'System Turnover','Net Metering','Project Complete'];
  current_stage text;
  next_stage public.lead_stage;
  current_position integer;
  next_position integer;
  note text;
begin
  if op is null or (op not in ('back','assign_assessment')
    and (op<>'advance' or input->>'expected_stage' is distinct from 'Net Metering')) then
    return public.project_workflow_before_progress_changes(op,input);
  end if;

  if actor_role is null or actor_role='Engineer' or target is null or not public.can_read_client(target) then
    raise exception 'Project progress staff access required' using errcode='42501';
  end if;
  select * into c from public.clients where id=target for update;
  if not found then raise exception 'Client unavailable'; end if;

  if op='assign_assessment' then
    if c.stage<>'Site Assessment' then raise exception 'Move the project to Site Assessment before assigning a visit.'; end if;
    assessor := (input->>'engineer')::uuid;
    if not exists(select 1 from public.employees where id=assessor and active and (role='Engineer' or field_engineer)) then
      raise exception 'Select an active engineer.';
    end if;
    if coalesce(input->>'starts_at','') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$'
      or coalesce(input->>'ends_at','') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' then
      raise exception 'Enter the assessment start and end times.';
    end if;
    visit_start := (input->>'starts_at')::timestamptz;
    visit_end := (input->>'ends_at')::timestamptz;
    site := btrim(input->>'address');
    if visit_end<=visit_start or site is null or char_length(site) not between 1 and 255 then
      raise exception 'Enter a valid assessment time range and site address.';
    end if;
    select * into visit from public.visits where client_id=target and cardinality(calendar_ids)=0
      and status='Scheduled' for update;
    if visit.revision is distinct from (input->>'expected_revision')::uuid then
      raise exception 'The assessment assignment changed. Refresh it before saving.';
    end if;
    if visit.id is null then
      if exists(select 1 from public.visits where client_id=target and kind='Site Assessment'
        and status='Scheduled' and ends_at>now()) then
        raise exception 'A site assessment is already scheduled. Open Visits to review it.';
      end if;
      insert into public.visits(client_id,kind,engineer,calendar_ids,starts_at,ends_at,address,status,sync_status)
      values(target,'Site Assessment',assessor,'{}',visit_start,visit_end,site,'Scheduled','Not scheduled');
    else
      if exists(select 1 from public.field_assessments where visit_id=visit.id and submitted_at is not null) then
        raise exception 'This site assessment was already submitted.';
      end if;
      update public.visits set engineer=assessor,starts_at=visit_start,ends_at=visit_end,address=site where id=visit.id;
    end if;
    return target;
  end if;

  if c.stage is distinct from (input->>'expected_stage')::public.lead_stage then
    raise exception 'The project stage has changed. Refresh and try again.';
  end if;
  if op='advance' then
    if not exists(select 1 from public.net_metering_applications where client_id=target and status='Done') then
      raise exception 'Record final net metering turnover to complete the project.';
    end if;
    next_stage := 'Project Complete';
  else
    current_stage := c.stage::text;
    if c.stage='Closed Lost' then
      select changes->'stage'->>'from' into current_stage from public.activity
      where client_id=target and entity='clients' and changes->'stage'->>'to'='Closed Lost'
      order by id desc limit 1;
    end if;
    current_stage := case current_stage when 'Follow-up' then 'Proposal' when 'Follow-up Visit' then 'Proposal'
      when 'Closed Won' then 'Contract Signing' else coalesce(current_stage,'Inquiry') end;
    current_position := array_position(stage_order,current_stage);
    next_stage := (input->>'target_stage')::public.lead_stage;
    next_position := array_position(stage_order,next_stage::text);
    if next_position is null or current_position is null or next_position>current_position
      or (next_position=current_position and c.stage<>'Closed Lost')
      or (next_stage='Net Metering' and c.net_metering_requested is distinct from true) then
      raise exception 'Choose an earlier stage on this project’s path.';
    end if;
    update public.net_metering_applications set phase=greatest(1,next_position-3)
    where client_id=target and phase<>greatest(1,next_position-3);
  end if;
  note := nullif(btrim(input->>'note'),'');
  if char_length(note)>500 then raise exception 'Stage notes have a 500 character limit' using errcode='23514'; end if;

  update public.clients set stage=next_stage where id=target;
  if note is not null then
    update public.activity set changes=changes||jsonb_build_object('stage_note',jsonb_build_object('to',note))
    where id=(select max(id) from public.activity where client_id=target and entity='clients' and changes ? 'stage');
  end if;
  return target;
end $$;

revoke execute on function public.project_workflow(text,jsonb) from public,anon;
grant execute on function public.project_workflow(text,jsonb) to authenticated;

-- Preserve visit ownership checks for office staff with field assignment access.
create or replace function public.field_assignments() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
begin
  if not public.can_submit_field_assessment() then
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

create or replace function public.field_prepare(visit uuid, notes text, photos jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v public.visits; a public.field_assessments; item record;
begin
  select * into v from public.visits where id=visit for update;
  if v.id is null or v.engineer is distinct from auth.uid() or v.status<>'Scheduled'
    or not public.can_submit_field_assessment() then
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

create or replace function public.field_finalize(visit uuid, submission uuid, draft_revision uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v public.visits; a public.field_assessments;
begin
  select * into v from public.visits where id=visit for update;
  if v.id is null or v.engineer is distinct from auth.uid() or v.status<>'Scheduled'
    or not public.can_submit_field_assessment() then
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

create or replace function public.field_photo_access(object_name text, writing boolean) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select exists (
    select 1 from public.field_assessments a join public.field_assessment_photos p on p.assessment_id=a.id
    join public.visits v on v.id=a.visit_id and v.client_id=a.client_id
    where p.object_key=object_name
      and case when writing then a.submitted_at is null and a.engineer_id=auth.uid()
        and v.engineer=auth.uid() and v.status='Scheduled' and public.can_submit_field_assessment()
      else a.submitted_at is not null and public.field_visit_read(a.visit_id,a.client_id) end
  )
$$;

notify pgrst, 'reload schema';
