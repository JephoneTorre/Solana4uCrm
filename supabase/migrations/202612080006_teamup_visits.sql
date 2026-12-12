alter table public.visits
  add column teamup_calendar_id text,
  add column revision uuid not null default gen_random_uuid(),
  drop constraint visits_status_check,
  add constraint visits_status_check check (status in ('Tentative','Scheduled','Cancelled')),
  drop constraint visits_sync_status_check,
  add constraint visits_sync_status_check check (sync_status in ('Not scheduled','Queued','Synced','Error')),
  add constraint visits_teamup_calendar_event_key unique (teamup_calendar_id,teamup_id);

-- Preserve uniqueness for pre-migration links until their calendar is verified and backfilled.
create unique index visits_unscoped_teamup_event on public.visits(teamup_id) where teamup_calendar_id is null;
alter table public.visits drop constraint visits_teamup_id_key;

create function public.refresh_visit_revision() returns trigger language plpgsql as $$
begin
  new.revision := gen_random_uuid();
  return new;
end $$;
create trigger refresh_visit_revision before update on public.visits
for each row execute function public.refresh_visit_revision();

alter function public.crm_write(text,jsonb) rename to crm_write_before_teamup;
revoke execute on function public.crm_write_before_teamup(text,jsonb) from authenticated;

create function public.crm_write(op text,p jsonb) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  access_role public.employee_role := public.employee_role_for_user();
  target uuid := (p->>'id')::uuid;
  client uuid := (p->>'client_id')::uuid;
  prior public.visits;
  saved public.visits;
  employee uuid;
  destination integer[];
  confirmed boolean := p->>'confirmed' is not distinct from 'true';
  changed uuid;
begin
  if op='retry' and exists(select 1 from public.integration_jobs where id=target and kind in ('teamup','inbound')) then
    if access_role is distinct from 'Admin' then raise exception 'Administrator access required' using errcode='42501'; end if;
    return public.crm_write('retry_visit',jsonb_build_object('id',
      (select resource_id from public.integration_jobs where id=target)));
  end if;
  if op='assessment' and exists(select 1 from public.visits where id=target and status='Tentative') then
    raise exception 'Schedule the visit before submitting an assessment';
  end if;
  if op not in ('visit','cancel_visit','retry_visit','reconcile') then
    return public.crm_write_before_teamup(op,p);
  end if;
  if access_role is null or access_role not in ('Admin','Dispatch','Sales/Intake')
    or (client is not null and not public.can_read_client(client)) then
    raise exception 'Staff visit access required' using errcode='42501';
  end if;

  if target is not null then
    select * into prior from public.visits where id=target for update;
    if not found or (client is not null and prior.client_id<>client) then raise exception 'Visit not found'; end if;
  end if;
  if op='retry_visit' then
    if prior.sync_status is distinct from 'Error' then raise exception 'No failed Teamup operation to retry'; end if;
    update public.integration_jobs set state='Queued',run_after=now(),attempts=0,error=null
    where id=(select id from public.integration_jobs
      where resource_id=target and kind in ('teamup','inbound') and state='Error' and error not like 'Conflict:%'
        and not exists(select 1 from public.integration_jobs pending where pending.resource_id=target
          and pending.kind in ('teamup','inbound') and pending.state in ('Queued','Running'))
      order by created_at desc limit 1)
    returning id into changed;
    if changed is null then raise exception 'No failed Teamup operation to retry'; end if;
    update public.visits set sync_status='Queued',sync_error=null where id=target
      and exists(select 1 from public.integration_jobs where id=changed and kind='teamup');
    return changed;
  elsif op='reconcile' then
    if prior.teamup_id is null or prior.sync_status='Queued' then raise exception 'Wait for the existing calendar operation'; end if;
    select id into changed from public.integration_jobs where resource_id=target and kind='inbound'
      and state in ('Queued','Running') and payload @> '{"manual":true}' limit 1;
    if found then return changed; end if;
    insert into public.integration_jobs(kind,resource_id,payload)
      values('inbound',target,'{"manual":true}') returning id into changed;
    return changed;
  end if;

  if client is null then raise exception 'Client is required'; end if;
  if target is not null then
    if prior.status='Cancelled' or prior.sync_status in ('Queued','Error') then
      raise exception 'Resolve the existing calendar operation before editing';
    end if;
    if (p ? 'expected_revision' and prior.revision::text is distinct from p->>'expected_revision')
      or (not p ? 'expected_revision' and (prior.status='Tentative' or prior.teamup_version is distinct from p->>'expected_version')) then
      raise exception 'The visit changed. Refresh it before editing.';
    end if;
  end if;
  if op='cancel_visit' then
    if target is null or not confirmed then raise exception 'Staff confirmation required'; end if;
    update public.visits set status='Cancelled',sync_status=case when teamup_id is null then 'Not scheduled' else 'Queued' end,
      sync_error=null where id=target returning * into saved;
  else
    employee := (p->>'engineer')::uuid;
    destination := array(select distinct jsonb_array_elements_text(p->'calendar_ids')::integer order by 1);
    if cardinality(destination)<>1 and (prior.id is null or destination<>prior.calendar_ids) then
      raise exception 'Choose one destination calendar';
    end if;
    if cardinality(destination)=0 or not destination <@ public.crm_calendars() then raise exception 'Choose an approved destination calendar'; end if;
    if coalesce(p->>'starts_at','') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' or coalesce(p->>'ends_at','') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$' then
      raise exception 'Explicit visit time offsets are required';
    end if;
    if nullif(trim(p->>'address'),'') is null or length(p->>'address')>255 then raise exception 'Enter a valid site address'; end if;
    if not exists(select 1 from public.employees where id=employee and active and role='Engineer') then raise exception 'Select an active engineer'; end if;
    if not confirmed and prior.status='Scheduled' then raise exception 'Confirm changes to a scheduled visit'; end if;
    if target is null then
      insert into public.visits(client_id,kind,engineer,calendar_ids,starts_at,ends_at,address,notes,status,sync_status)
      values(client,p->>'kind',employee,destination,(p->>'starts_at')::timestamptz,(p->>'ends_at')::timestamptz,
        trim(p->>'address'),coalesce(p->>'notes',''),case when confirmed then 'Scheduled' else 'Tentative' end,
        case when confirmed then 'Queued' else 'Not scheduled' end) returning * into saved;
    else
      update public.visits set kind=p->>'kind',engineer=employee,calendar_ids=destination,starts_at=(p->>'starts_at')::timestamptz,
        ends_at=(p->>'ends_at')::timestamptz,address=trim(p->>'address'),notes=coalesce(p->>'notes',''),
        status=case when confirmed then 'Scheduled' else 'Tentative' end,
        sync_status=case when confirmed then 'Queued' else 'Not scheduled' end,sync_error=null
      where id=target returning * into saved;
    end if;
  end if;

  if saved.sync_status='Queued' then
    insert into public.integration_jobs(kind,resource_id,payload)
    values('teamup',saved.id,jsonb_build_object('fields',to_jsonb(array_remove(array[
      case when prior.kind is distinct from saved.kind then 'title' end,
      case when prior.engineer is distinct from saved.engineer then 'who' end,
      case when prior.calendar_ids is distinct from saved.calendar_ids then 'subcalendar_ids' end,
      case when prior.starts_at is distinct from saved.starts_at then 'start_dt' end,
      case when prior.ends_at is distinct from saved.ends_at then 'end_dt' end,
      case when prior.address is distinct from saved.address then 'location' end,
      case when prior.notes is distinct from saved.notes then 'notes' end
    ],null))));
  end if;
  return saved.id;
end $$;
revoke execute on function public.crm_write(text,jsonb) from public,anon;
grant execute on function public.crm_write(text,jsonb) to authenticated;

create or replace function public.can_read_client(target uuid) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select coalesce(public.employee_role_for_user()<>'Engineer',false) or
    (public.employee_role_for_user()='Engineer' and (
      exists(select 1 from public.clients where id=target and owner=auth.uid()) or
      exists(select 1 from public.visits where client_id=target and engineer=auth.uid()
        and (status='Scheduled' or (status='Cancelled' and teamup_id is not null))) or
      exists(select 1 from public.tasks where client_id=target and assignee=auth.uid())
    ))
$$;
alter policy visit_read on public.visits using (public.can_read_client(client_id)
  and (public.employee_role_for_user()<>'Engineer' or
    (engineer=auth.uid() and (status='Scheduled' or (status='Cancelled' and teamup_id is not null)))));

alter table public.teamup_deliveries drop constraint teamup_deliveries_pkey;
alter table public.teamup_deliveries add column calendar_id text not null default '';
alter table public.teamup_deliveries add primary key (calendar_id,id);
alter table public.teamup_deliveries alter column calendar_id drop default;

drop function public.queue_inbound(text,text[]);
create function public.queue_teamup_delivery(calendar_id text,delivery_id text,event_ids text[],removed_ids text[]) returns void
language sql security definer set search_path=pg_catalog,public as $$
  with incoming as (
    insert into public.teamup_deliveries(calendar_id,id) values($1,$2) on conflict do nothing returning id
  )
  insert into public.integration_jobs(kind,resource_id,payload)
  select 'inbound',v.id,jsonb_build_object('removed',v.teamup_id=any($4))
    from public.visits v cross join incoming where v.teamup_calendar_id=$1 and v.teamup_id=any($3)
$$;
revoke execute on function public.queue_teamup_delivery(text,text,text[],text[]) from public,anon,authenticated;
grant execute on function public.queue_teamup_delivery(text,text,text[],text[]) to service_role;

-- An expired final lease must also advance the visit out of Pending.
create function public.fail_expired_teamup_job() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if old.kind in ('teamup','inbound') and old.state='Running'
    and new.state='Error' and new.error='Worker lease expired after maximum attempts' then
    update public.visits set sync_status='Error',sync_error=new.error where id=new.resource_id
      and ((old.kind='teamup' and sync_status='Queued') or (old.kind='inbound' and sync_status='Synced'));
  end if;
  return new;
end $$;
create trigger fail_expired_teamup_job after update on public.integration_jobs
for each row execute function public.fail_expired_teamup_job();

create or replace function public.claim_job(job_kind text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare j public.integration_jobs; details jsonb;
begin
  -- The advisory lock coordinates only the claim transactions. HTTP runs outside the transaction.
  if not pg_try_advisory_xact_lock(hashtext('crm claim integration job')) then return null; end if;
  update public.integration_jobs set state='Error',error='Worker lease expired after maximum attempts',lease_token=null,lease_until=null
    where kind=job_kind and state='Running' and lease_until<now() and attempts>=8;
  select job.* into j from public.integration_jobs job
    left join public.visits v on v.id=job.resource_id and job.kind<>'archive'
    where job.kind=job_kind and job.attempts<8
      and ((job.state='Queued' and job.run_after<=now()) or (job.state='Running' and job.lease_until<now()))
      and (job.kind<>'inbound' or v.sync_status<>'Queued')
      and (job.kind='archive' or not exists(select 1 from public.integration_jobs active
        where active.resource_id=job.resource_id and active.kind in ('inbound','teamup')
          and active.state='Running' and active.lease_until>=now()))
    order by job.created_at for update of job skip locked limit 1;
  if not found then return null; end if;
  update public.integration_jobs set state='Running',attempts=attempts+1,lease_token=gen_random_uuid(),
    lease_until=now()+case when job_kind='archive' then interval '10 minutes' else interval '2 minutes' end
    where id=j.id returning * into j;
  if job_kind='archive' then
    select jsonb_build_object('file',to_jsonb(f),'isb',c.isb,'folder',c.archive_folder) into details
    from public.files f join public.clients c on c.id=f.client_id where f.id=j.resource_id;
  else
    select jsonb_build_object('visit',to_jsonb(v),'isb',c.isb,'engineer_name',e.name,
      'allowed_calendars',(select teamup_calendars from public.crm_settings),
      'engineers',(select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name)),'[]')
        from public.employees where active and role='Engineer')) into details
    from public.visits v join public.clients c on c.id=v.client_id join public.employees e on e.id=v.engineer
    where v.id=j.resource_id;
  end if;
  return to_jsonb(j)||coalesce(details,'{}');
end $$;

drop function public.mark_create(uuid,uuid);
create function public.mark_create(job_id uuid,token uuid,calendar_id text) returns boolean
language sql security definer set search_path=pg_catalog,public as $$
  with changed as (
    update public.integration_jobs set payload=payload||jsonb_build_object('create_attempted',true,'calendar_id',$3)
    where id=$1 and lease_token=$2 and lease_until>now() and kind='teamup' and state='Running'
      and not payload ? 'create_attempted' returning id
  ) select exists(select 1 from changed)
$$;
revoke execute on function public.mark_create(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.mark_create(uuid,uuid,text) to service_role;

alter function public.finish_job(uuid,uuid,text,jsonb) rename to finish_job_before_teamup;
revoke execute on function public.finish_job_before_teamup(uuid,uuid,text,jsonb) from service_role;

create function public.finish_job(job_id uuid,token uuid,kind_filter text,outcome jsonb) returns boolean
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  j public.integration_jobs;
  current_visit public.visits;
  reason text := outcome->>'error';
  final_error boolean;
begin
  if kind_filter='archive' then return public.finish_job_before_teamup(job_id,token,kind_filter,outcome); end if;
  -- Visit writes and retries take the visit lock before touching its jobs.
  select v.* into current_visit from public.visits v join public.integration_jobs job on job.resource_id=v.id
    where job.id=job_id and job.kind=kind_filter for update of v;
  select * into j from public.integration_jobs where id=job_id and lease_token=token and kind=kind_filter
    and state='Running' and lease_until>now() for update;
  if not found then return false; end if;
  if j.kind='inbound' and (current_visit.sync_status='Queued'
    or current_visit.revision::text is distinct from outcome->>'revision') then
    update public.integration_jobs set state='Queued',attempts=attempts-1,run_after=now()+interval '15 seconds',
      lease_token=null,lease_until=null where id=j.id;
    return true;
  end if;
  final_error := reason is not null and (j.attempts>=8 or outcome->>'terminal'='true');
  update public.integration_jobs set state=case when reason is null then 'Done' when final_error then 'Error' else 'Queued' end,
    error=reason,run_after=now()+make_interval(secs=>least(1800,15*(2^j.attempts)::integer)),
    payload=case when outcome->>'clear_create'='true' then payload-'create_attempted' else payload end,
    lease_token=null,lease_until=null where id=j.id;

  if j.kind='teamup' then
    update public.visits set sync_status=case when reason is null then 'Synced' when final_error then 'Error' else 'Queued' end,
      sync_error=reason,teamup_id=coalesce(outcome->>'event_id',teamup_id),teamup_version=coalesce(outcome->>'version',teamup_version),
      teamup_calendar_id=coalesce(outcome->>'calendar_id',teamup_calendar_id),
      remote_title=coalesce(outcome->>'title',remote_title),remote_engineer=coalesce(outcome->>'engineer_name',remote_engineer),
      starts_at=coalesce((outcome#>>'{reconciled,starts_at}')::timestamptz,starts_at),
      ends_at=coalesce((outcome#>>'{reconciled,ends_at}')::timestamptz,ends_at),
      address=coalesce(outcome#>>'{reconciled,address}',address),notes=coalesce(outcome#>>'{reconciled,notes}',notes),
      engineer=coalesce((outcome#>>'{reconciled,engineer}')::uuid,engineer),
      calendar_ids=case when outcome ? 'reconciled' then
        array(select jsonb_array_elements_text(outcome#>'{reconciled,calendar_ids}')::integer) else calendar_ids end
    where id=j.resource_id;
  elsif final_error then
    update public.visits set sync_status='Error',sync_error=reason where id=j.resource_id and coalesce(sync_error,'') not like 'Conflict:%';
  elsif reason is null and outcome ? 'remote_version' then
    update public.visits set teamup_version=outcome->>'remote_version',
      status=case when outcome->>'cancelled'='true' then 'Cancelled' else 'Scheduled' end,
      starts_at=coalesce((outcome->>'starts_at')::timestamptz,starts_at),
      ends_at=coalesce((outcome->>'ends_at')::timestamptz,ends_at),
      address=coalesce(outcome->>'address',address),notes=coalesce(outcome->>'notes',notes),
      remote_title=coalesce(outcome->>'title',remote_title),remote_engineer=coalesce(outcome->>'engineer_name',remote_engineer),
      engineer=coalesce((outcome->>'engineer')::uuid,engineer),
      calendar_ids=case when outcome ? 'calendar_ids' then array(select jsonb_array_elements_text(outcome->'calendar_ids')::integer) else calendar_ids end,
      sync_status='Synced',sync_error=null where id=j.resource_id;
    update public.integration_jobs set state='Done' where resource_id=j.resource_id
      and state='Error' and (kind='inbound' or (kind='teamup' and error like 'Conflict:%'));
  end if;
  return true;
end $$;
revoke execute on function public.finish_job(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.finish_job(uuid,uuid,text,jsonb) to service_role;
