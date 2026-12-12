create function public.crm_write(op text, p jsonb) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  who uuid := auth.uid(); access_role public.employee_role := public.employee_role_for_user();
  target uuid := (p->>'id')::uuid; client uuid := (p->>'client_id')::uuid;
  employee uuid; visit public.visits; inquiry public.inquiries; task public.tasks;
  changed uuid; destination integer[];
begin
  if access_role is null then raise exception 'Employee access required' using errcode='42501'; end if;
  if client is not null and not public.can_read_client(client) then raise exception 'Client access required' using errcode='42501'; end if;
  if access_role='Engineer' and op not in ('task_status','file_prepare','assessment') then
    raise exception 'Your role cannot perform this action' using errcode='42501';
  end if;
  case op
  when 'inquiry' then
    if p->>'approved' is distinct from 'true' then raise exception 'Review and approve the inquiry first'; end if;
    if nullif(trim(p->>'isb'),'') is not null then
      select id into client from public.clients where lower(isb)=lower(trim(p->>'isb'));
      if client is null then
        if coalesce(p->>'create_client','false') <> 'true' then raise exception 'Confirm the assigned ISB ID to create the client'; end if;
        if not exists(select 1 from public.crm_settings where trim(p->>'isb') ~ ('^('||isb_pattern||')$')) then
          raise exception 'Use an ISB ID assigned under the configured company format';
        end if;
        if coalesce(p#>>'{draft,name}','')='' then raise exception 'A client name is required'; end if;
        insert into public.clients(isb,name,contact,address,interest,owner)
        values(trim(p->>'isb'),p#>>'{draft,name}',p#>>'{draft,contact}',p#>>'{draft,address}',p#>>'{draft,interest}',who)
        returning id into client;
      elsif coalesce(p->>'create_client','false')='true' and (p->>'matched_client')::uuid is distinct from client then
        raise exception 'This ISB ID already exists. Confirm the matching client.';
      elsif (p->>'matched_client')::uuid is distinct from client then
        raise exception 'Confirm the matching client';
      end if;
    else
      client := null;
    end if;
    if target is null then
      insert into public.inquiries(client_id,source,raw_text,draft,reviewed_by)
      values(client,p->>'source',p->>'raw_text',p->'draft',who) returning id into changed;
    else
      select * into inquiry from public.inquiries where id=target for update;
      if not found or inquiry.client_id is not null or client is null then raise exception 'Inquiry is no longer awaiting an ISB ID'; end if;
      update public.inquiries set client_id=client,draft=p->'draft',reviewed_by=who where id=target returning id into changed;
    end if;
  when 'client' then
    employee := (p->>'owner')::uuid;
    if employee is not null and not exists(select 1 from public.employees where id=employee and active) then raise exception 'Select an active owner'; end if;
    update public.clients set name=p->>'name',contact=p->>'contact',address=p->>'address',
      interest=p->>'interest',stage=(p->>'stage')::public.lead_stage,owner=employee,
      next_action=p->>'next_action',archive_folder=nullif(p->>'archive_folder','') where id=target returning id into changed;
  when 'task' then
    employee := (p->>'assignee')::uuid;
    if not exists(select 1 from public.employees where id=employee and active) then raise exception 'Select an active assignee'; end if;
    insert into public.tasks(client_id,title,assignee,due_date)
    values(client,p->>'title',employee,(p->>'due_date')::date) returning id into changed;
  when 'task_status' then
    select * into task from public.tasks where id=target for update;
    if not found or (access_role='Engineer' and task.assignee<>who) then raise exception 'Task access required' using errcode='42501'; end if;
    update public.tasks set status=(p->>'status')::public.task_status,
      pending_reason=p->>'pending_reason',next_check=(p->>'next_check')::date where id=target returning id into changed;
  when 'proposal' then
    if target is null then
      insert into public.proposals(client_id,title,amount,status,notes)
      values(client,p->>'title',(p->>'amount')::numeric,p->>'status',p->>'notes') returning id into changed;
    else
      update public.proposals set title=p->>'title',amount=(p->>'amount')::numeric,status=p->>'status',notes=p->>'notes'
      where id=target and client_id=client returning id into changed;
    end if;
  when 'visit','cancel_visit' then
    if access_role not in ('Admin','Dispatch','Sales/Intake') or p->>'confirmed' is distinct from 'true' then
      raise exception 'Staff confirmation required' using errcode='42501';
    end if;
    if target is not null then
      select * into visit from public.visits where id=target for update;
      if not found or visit.client_id<>client then raise exception 'Visit not found'; end if;
      if visit.status='Cancelled' or visit.sync_status='Queued' then raise exception 'Wait for the existing calendar operation'; end if;
      if visit.sync_status='Error' then raise exception 'Resolve the calendar error before editing'; end if;
      if visit.teamup_version is distinct from p->>'expected_version' then raise exception 'The visit changed. Refresh it before editing.'; end if;
    end if;
    if op='cancel_visit' then
      update public.visits set status='Cancelled',sync_status='Queued',sync_error=null where id=target returning id into changed;
    else
      employee := (p->>'engineer')::uuid;
      destination := array(select distinct jsonb_array_elements_text(p->'calendar_ids')::integer);
      if cardinality(destination)=0 or not destination <@ public.crm_calendars() then raise exception 'Choose an approved destination calendar'; end if;
      if p->>'starts_at' !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' or p->>'ends_at' !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' then
        raise exception 'Explicit visit time offsets are required';
      end if;
      if not exists(select 1 from public.employees where id=employee and active and role='Engineer') then raise exception 'Select an active engineer'; end if;
      if target is null then
        insert into public.visits(client_id,kind,engineer,calendar_ids,starts_at,ends_at,address,notes)
        values(client,p->>'kind',employee,destination,
          (p->>'starts_at')::timestamptz,(p->>'ends_at')::timestamptz,p->>'address',p->>'notes') returning id into changed;
      else
        update public.visits set kind=p->>'kind',engineer=employee,
          calendar_ids=destination,
          starts_at=(p->>'starts_at')::timestamptz,ends_at=(p->>'ends_at')::timestamptz,
          address=p->>'address',notes=p->>'notes',sync_status='Queued',sync_error=null where id=target returning id into changed;
      end if;
    end if;
    insert into public.integration_jobs(kind,resource_id) values('teamup',changed);
  when 'file_prepare' then
    changed := gen_random_uuid();
    insert into public.files(id,client_id,uploader,name,object_key,size_bytes)
    values(changed,client,who,p->>'name',client::text||'/'||changed::text,(p->>'size_bytes')::integer);
  when 'assessment' then
    update public.visits set assessment=p->'assessment' where id=target and kind='Site Assessment'
      and (access_role in ('Admin','Dispatch') or engineer=who) returning id into changed;
    if changed is not null then
      insert into public.activity(client_id,actor,entity,action,entity_id,changes)
      select client_id,who,'visits','assessment submitted',id,'{}' from public.visits where id=changed;
    end if;
  when 'employee' then
    if access_role<>'Admin' or target=who then raise exception 'Administrator access required'; end if;
    update public.employees set active=(p->>'active')::boolean where id=target returning id into changed;
    if changed is not null then
      insert into public.activity(actor,entity,action,entity_id,changes)
      values(who,'employees','access changed',changed,jsonb_build_object('active',(p->>'active')::boolean));
    end if;
  when 'retry' then
    if access_role<>'Admin' then raise exception 'Administrator access required'; end if;
    update public.integration_jobs set state='Queued',run_after=now(),error=null,attempts=0,lease_token=null,lease_until=null
    where id=target and state='Error' and coalesce(error,'') not like 'Conflict:%'
    returning id,resource_id into changed,client;
    if changed is not null then
      update public.files set archive_status='Pending' where id=client and archive_status='Error';
      update public.visits set sync_status='Queued',sync_error=null where id=client and sync_status='Error';
    end if;
  when 'reconcile' then
    if access_role<>'Admin' then raise exception 'Administrator access required'; end if;
    insert into public.integration_jobs(kind,resource_id)
      select 'inbound',id from public.visits where id=target and teamup_id is not null
      returning id into changed;
  else raise exception 'Unknown operation';
  end case;
  if changed is null then raise exception 'Record unavailable or changed'; end if;
  return changed;
end $$;

create function public.finalize_file(target uuid, employee uuid) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare f public.files;
begin
  select * into f from public.files where id=target and uploader=employee for update;
  if not found then raise exception 'Upload unavailable'; end if;
  if not f.available then
    update public.files set available=true where id=target;
    insert into public.integration_jobs(kind,resource_id) values('archive',target);
    insert into public.activity(client_id,actor,entity,action,entity_id,changes)
    values(f.client_id,employee,'files','uploaded',target,'{}');
  end if;
  return target;
end $$;

create function public.claim_job(job_kind text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare j public.integration_jobs; details jsonb;
begin
  update public.integration_jobs set state='Error',error='Worker lease expired after maximum attempts',lease_token=null,lease_until=null
    where kind=job_kind and state='Running' and lease_until<now() and attempts>=8;
  select * into j from public.integration_jobs where kind=job_kind and attempts<8 and
    ((state='Queued' and run_after<=now()) or (state='Running' and lease_until<now()))
    order by created_at for update skip locked limit 1;
  if not found then return null; end if;
  update public.integration_jobs set state='Running',attempts=attempts+1,lease_token=gen_random_uuid(),
    lease_until=now()+case when job_kind='archive' then interval '10 minutes' else interval '2 minutes' end
    where id=j.id returning * into j;
  if job_kind='archive' then
    select jsonb_build_object('file',to_jsonb(f),'isb',c.isb,'folder',c.archive_folder) into details
    from public.files f join public.clients c on c.id=f.client_id where f.id=j.resource_id;
  else
    select jsonb_build_object('visit',to_jsonb(v),'isb',c.isb,'client_name',c.name,'engineer_name',e.name) into details
    from public.visits v join public.clients c on c.id=v.client_id join public.employees e on e.id=v.engineer
    where v.id=j.resource_id;
  end if;
  return to_jsonb(j)||coalesce(details,'{}');
end $$;

create function public.finish_job(job_id uuid, token uuid, kind_filter text, outcome jsonb) returns boolean
language plpgsql security definer set search_path=pg_catalog,public as $$
declare j public.integration_jobs; reason text := outcome->>'error'; final_error boolean;
begin
  select * into j from public.integration_jobs where id=job_id and lease_token=token and kind=kind_filter
    and state='Running' and lease_until>now() for update;
  if not found then return false; end if;
  final_error := reason is not null and (j.attempts>=8 or outcome->>'terminal'='true');
  update public.integration_jobs set state=case when reason is null then 'Done' when final_error then 'Error' else 'Queued' end,
    error=reason,run_after=now()+make_interval(secs=>least(1800,15*(2^j.attempts)::integer)),
    payload=case when j.kind='teamup' and outcome->>'clear_create'='true' then payload-'create_attempted' else payload end,
    lease_token=null,lease_until=null where id=j.id;
  if j.kind='archive' then
    update public.files set archive_status=case when reason is null then 'Saved locally' when final_error then 'Error' else 'Pending' end,
      archived_path=case when reason is null then outcome->>'path' else archived_path end where id=j.resource_id;
  elsif j.kind='teamup' then
    update public.visits set sync_status=case when reason is null then 'Synced' when final_error then 'Error' else 'Queued' end,
      sync_error=reason,teamup_id=coalesce(outcome->>'event_id',teamup_id),teamup_version=coalesce(outcome->>'version',teamup_version),
      remote_title=case when reason is null then outcome->>'title' else remote_title end,
      remote_engineer=case when reason is null then outcome->>'engineer_name' else remote_engineer end
    where id=j.resource_id;
  elsif reason is null and outcome ? 'remote_version' then
    update public.visits set teamup_version=outcome->>'remote_version',
      status=case when outcome->>'cancelled'='true' then 'Cancelled' else 'Scheduled' end,
      starts_at=coalesce((outcome->>'starts_at')::timestamptz,starts_at),
      ends_at=coalesce((outcome->>'ends_at')::timestamptz,ends_at),
      address=coalesce(outcome->>'address',address),
      notes=coalesce(outcome->>'notes',notes),
      remote_title=coalesce(outcome->>'title',remote_title),
      remote_engineer=coalesce(outcome->>'engineer_name',remote_engineer),
      engineer=coalesce((select min(id::text)::uuid from public.employees
        where role='Engineer' and active and lower(name)=lower(outcome->>'engineer_name') having count(*)=1),engineer),
      calendar_ids=case when outcome ? 'calendar_ids' then array(select jsonb_array_elements_text(outcome->'calendar_ids')::integer) else calendar_ids end,
      sync_status='Synced',sync_error=null
    where id=j.resource_id and teamup_version is not distinct from (outcome->>'previous_version')
      and (sync_status='Synced' or (sync_status='Error' and sync_error like 'Conflict:%'));
    if found then
      update public.integration_jobs set state='Done' where resource_id=j.resource_id and kind='teamup' and state='Error' and error like 'Conflict:%';
    end if;
  end if;
  return true;
end $$;

create function public.queue_inbound(delivery_id text,event_ids text[]) returns void
language sql security definer set search_path=pg_catalog,public as $$
  with incoming as (
    insert into public.teamup_deliveries(id) values(delivery_id) on conflict do nothing returning id
  )
  insert into public.integration_jobs(kind,resource_id)
    select 'inbound',v.id from public.visits v cross join incoming where v.teamup_id=any(event_ids)
$$;

create function public.archive_object(job_id uuid, token uuid) returns text
language sql stable security definer set search_path=pg_catalog,public as $$
  select f.object_key from public.integration_jobs j join public.files f on f.id=j.resource_id
  where j.id=job_id and j.lease_token=token and j.kind='archive' and j.state='Running' and j.lease_until>now()
$$;

revoke execute on function public.crm_write(text,jsonb) from public,anon;
grant execute on function public.crm_write(text,jsonb) to authenticated;
revoke execute on function public.finalize_file(uuid,uuid),public.claim_job(text),public.finish_job(uuid,uuid,text,jsonb),
  public.queue_inbound(text,text[]),public.archive_object(uuid,uuid) from public,anon,authenticated;
grant execute on function public.finalize_file(uuid,uuid),public.claim_job(text),public.finish_job(uuid,uuid,text,jsonb),
  public.queue_inbound(text,text[]),public.archive_object(uuid,uuid) to service_role;

create function public.mark_create(job_id uuid,token uuid) returns boolean
language sql security definer set search_path=pg_catalog,public as $$
  with changed as (
    update public.integration_jobs set payload=payload||'{"create_attempted":true}'::jsonb
    where id=job_id and lease_token=token and lease_until>now() and kind='teamup' and state='Running'
      and not payload ? 'create_attempted' returning id
  ) select exists(select 1 from changed)
$$;
create function public.approve_employee(target uuid,employee_email text,employee_name text,employee_role public.employee_role,actor uuid) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if target=actor or not exists(select 1 from public.employees where id=actor and active and role='Admin') then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  insert into public.employees(id,email,name,role,active) values(target,employee_email,employee_name,employee_role,true)
    on conflict(id) do update set name=excluded.name,role=excluded.role,active=true;
  insert into public.activity(actor,entity,action,entity_id,changes)
    values(actor,'employees','approved',target,jsonb_build_object('role',employee_role));
  return target;
end $$;
revoke execute on function public.mark_create(uuid,uuid),public.approve_employee(uuid,text,text,public.employee_role,uuid) from public,anon,authenticated;
grant execute on function public.mark_create(uuid,uuid),public.approve_employee(uuid,text,text,public.employee_role,uuid) to service_role;
