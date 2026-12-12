create table public.calendar_connections (
  id text primary key,
  name text not null,
  provider_id text unique check (provider_id ~ '^[A-Za-z0-9]+$'),
  staff_url text,
  subcalendars integer[] not null default '{}',
  view_roles public.employee_role[] not null default '{}',
  edit_roles public.employee_role[] not null default '{}',
  enabled boolean not null default false,
  writes_enabled boolean not null default false,
  past_days integer not null default 30 check (past_days between 0 and 365),
  future_days integer not null default 90 check (future_days between 0 and 365),
  next_sync_at timestamptz not null default now(),
  last_sync_at timestamptz,
  sync_error text,
  check (edit_roles <@ view_roles),
  check (not enabled or (provider_id is not null and cardinality(subcalendars)>0)),
  check (staff_url is null or (provider_id is not null and staff_url ~ ('^https://teamup[.]com/c/'||provider_id||'(/[A-Za-z0-9-]+)?/?$')))
);
insert into public.calendar_connections(id,name) values
  ('ceramico','CERAMICO ARTS & CRAFTS'),('commercial','S4U COMMERCIAL'),('general','S4U GENERAL'),
  ('residential','S4U RESIDENTIAL'),('services','S4U SERVICES'),('technical','S4U TECHNICAL INSTALLATION');

create table public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  calendar_id text not null references public.calendar_connections,
  teamup_id text,
  version text,
  client_id uuid references public.clients,
  visit_id uuid unique references public.visits,
  details jsonb not null,
  baseline jsonb,
  recurring boolean not null default false,
  cancelled boolean not null default false,
  sync_status text not null default 'Pending' check (sync_status in ('Pending','Synced','Failed')),
  sync_error text,
  conflict jsonb,
  revision uuid not null default gen_random_uuid(),
  unique(calendar_id,teamup_id)
);
create index calendar_event_client on public.calendar_events(client_id);
create table public.calendar_event_history (
  id bigint generated always as identity primary key,
  event_id uuid not null references public.calendar_events,
  calendar_id text not null references public.calendar_connections,
  actor uuid,
  action text not null,
  previous jsonb,
  current jsonb not null,
  created_at timestamptz not null default now()
);
create table public.calendar_event_retired (
  calendar_id text references public.calendar_connections,
  teamup_id text,
  primary key(calendar_id,teamup_id)
);
alter table public.calendar_connections enable row level security;
alter table public.calendar_events enable row level security;
alter table public.calendar_event_history enable row level security;
alter table public.calendar_event_retired enable row level security;
revoke all on public.calendar_connections, public.calendar_events, public.calendar_event_history, public.calendar_event_retired from public,anon,authenticated;
alter table public.integration_jobs drop constraint integration_jobs_kind_check;
alter table public.integration_jobs add constraint integration_jobs_kind_check
  check (kind in ('archive','teamup','inbound','calendar-write','calendar-read','calendar-scan'));
create unique index calendar_write_job on public.integration_jobs(resource_id)
  where kind='calendar-write' and state in ('Queued','Running','Error');
create index calendar_read_job on public.integration_jobs((payload->>'calendar_id')) where kind='calendar-scan' and state in ('Queued','Running');

create function public.calendar_access(connection text,editing boolean) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select coalesce((select public.employee_role_for_user()='Admin' or
      (enabled and public.employee_role_for_user()=any(case when editing then edit_roles else view_roles end))
    from public.calendar_connections where id=connection),false)
$$;

create function public.calendar_snapshot(first_day text,last_day text,client_filter uuid default null) returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
  select jsonb_build_object('connections',coalesce((
    select jsonb_agg(case when public.employee_role_for_user()='Admin' then to_jsonb(c) else
      jsonb_build_object('id',c.id,'name',c.name,'enabled',c.enabled,'writes_enabled',c.writes_enabled,
        'staff_url',c.staff_url,'subcalendars',c.subcalendars) end ||
      jsonb_build_object('can_edit',c.enabled and c.writes_enabled and public.calendar_access(c.id,true)) order by c.name)
    from public.calendar_connections c where public.calendar_access(c.id,false)),'[]'),
  'events',coalesce((select jsonb_agg(case when e.client_id is null or public.can_read_client(e.client_id) then to_jsonb(e)
      else to_jsonb(e)-'client_id'-'visit_id' end order by details->>'start_dt',e.id)
    from public.calendar_events e where public.calendar_access(e.calendar_id,false)
      and (client_filter is null or (e.client_id=client_filter and public.can_read_client(client_filter)))
      and (case when e.details->>'all_day'='true' then e.details->>'start_dt'
        else ((e.details->>'start_dt')::timestamptz at time zone 'Asia/Manila')::date::text end)<=last_day
      and (case when e.details->>'all_day'='true' then e.details->>'end_dt'
        else ((e.details->>'end_dt')::timestamptz at time zone 'Asia/Manila')::date::text end)>=first_day),'[]'))
$$;

create function public.calendar_setup(connection text,settings jsonb) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare prior public.calendar_connections;
begin
  if public.employee_role_for_user() is distinct from 'Admin' then raise exception 'Administrator access required' using errcode='42501'; end if;
  select * into strict prior from public.calendar_connections where id=connection for update;
  if prior.provider_id is not null and prior.provider_id is distinct from (settings->>'provider_id')
    and (exists(select 1 from public.calendar_events where calendar_id=connection) or
      exists(select 1 from public.integration_jobs where (payload->>'calendar_id'=connection or payload->>'destination'=connection)
        and state in ('Queued','Running','Error'))) then
    raise exception 'This connection already has synced events or jobs. Its Teamup calendar ID cannot be reassigned.';
  end if;
  update public.calendar_connections set provider_id=settings->>'provider_id',staff_url=settings->>'staff_url',
    subcalendars=array(select distinct jsonb_array_elements_text(settings->'subcalendars')::integer order by 1),
    view_roles=array(select jsonb_array_elements_text(settings->'view_roles')::public.employee_role),
    edit_roles=array(select jsonb_array_elements_text(settings->'edit_roles')::public.employee_role),
    enabled=(settings->>'enabled')::boolean,writes_enabled=(settings->>'writes_enabled')::boolean,
    past_days=(settings->>'past_days')::integer,future_days=(settings->>'future_days')::integer,next_sync_at=now()
    where id=connection;
end $$;

create function public.record_calendar_event() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if tg_op='UPDATE' and (old.details,old.calendar_id,old.client_id,old.cancelled,old.sync_status,old.conflict,old.teamup_id)
      is not distinct from (new.details,new.calendar_id,new.client_id,new.cancelled,new.sync_status,new.conflict,new.teamup_id) then return new; end if;
  insert into public.calendar_event_history(event_id,calendar_id,actor,action,previous,current)
    values(new.id,new.calendar_id,auth.uid(),lower(tg_op),to_jsonb(old),to_jsonb(new));
  if new.client_id is not null and (tg_op='INSERT' or (old.details,old.calendar_id,old.client_id,old.cancelled)
      is distinct from (new.details,new.calendar_id,new.client_id,new.cancelled)) then
    insert into public.activity(client_id,actor,entity,action,entity_id,changes)
      values(new.client_id,auth.uid(),'calendar_events',
        case when tg_op='INSERT' then 'linked' when new.cancelled then 'cancelled' else 'updated' end,new.id,
        jsonb_build_object('calendar_id',jsonb_build_object('to',new.calendar_id)));
  end if;
  return new;
end $$;
create trigger calendar_history after insert or update on public.calendar_events for each row execute function public.record_calendar_event();

create function public.calendar_action(op text,input jsonb,allow_writes boolean) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare e public.calendar_events; destination public.calendar_connections; source public.calendar_connections;
  target uuid := (input->>'id')::uuid; connection text := input->>'calendar_id';
  linked_client uuid; desired jsonb; changed uuid;
begin
  if public.employee_role_for_user() is null then raise exception 'Employee access required' using errcode='42501'; end if;
  if target is not null then
    select * into e from public.calendar_events where id=target for update;
    if not found or not public.calendar_access(e.calendar_id,true) then raise exception 'Calendar edit access required' using errcode='42501'; end if;
    if e.revision::text is distinct from (input->>'revision') then raise exception 'The event changed. Refresh it before editing.'; end if;
    select * into source from public.calendar_connections c where c.id=e.calendar_id;
  end if;

  if op='accept_remote' then
    if e.sync_status is distinct from 'Failed' or e.conflict is null or e.conflict->>'partial'='true' then
      raise exception 'This conflict requires review in Teamup';
    end if;
    update public.calendar_events set details=coalesce(e.conflict->'details',details),baseline=coalesce(e.conflict->'details',baseline),
      version=coalesce(e.conflict->>'version',version),recurring=coalesce((e.conflict->>'recurring')::boolean,recurring),
      cancelled=coalesce((e.conflict->>'cancelled')::boolean,false),sync_status='Synced',sync_error=null,conflict=null,
      revision=gen_random_uuid() where id=target;
    update public.integration_jobs set state='Done' where resource_id=target and kind='calendar-write' and state='Error';
    return target;
  end if;

  if not allow_writes then raise exception 'Teamup writes have not been enabled' using errcode='42501'; end if;
  if target is not null and (not source.enabled or not source.writes_enabled) then
    raise exception 'Teamup writes are disabled for this calendar' using errcode='42501';
  end if;
  if op='retry' then
    if e.sync_status is distinct from 'Failed' or (e.conflict is not null and coalesce(e.conflict->>'partial','false')<>'true') then raise exception 'Review the sync error before retrying'; end if;
    update public.integration_jobs j set state='Queued',attempts=0,error=null,run_after=now()
      where j.kind='calendar-write' and j.resource_id=target and j.state='Error'
        and public.calendar_access(j.payload->>'destination',true)
        and exists(select 1 from public.calendar_connections c where c.id=j.payload->>'destination' and c.enabled and c.writes_enabled)
      returning j.id into changed;
    if changed is null then raise exception 'Retry is unavailable for this event'; end if;
    update public.calendar_events set sync_status='Pending',sync_error=null,revision=gen_random_uuid() where id=target;
    return target;
  end if;

  if target is not null and (e.recurring or e.cancelled or e.sync_status<>'Synced') then
    raise exception 'Only active, synced, non-recurring events can be edited';
  end if;
  if op='cancel' then
    if target is null or input->>'confirmed' is distinct from 'true' then raise exception 'Confirm the cancellation'; end if;
    connection := e.calendar_id;
  elsif op='save' then
    if not public.calendar_access(connection,true) then raise exception 'Calendar edit access required' using errcode='42501'; end if;
    select * into strict destination from public.calendar_connections c where c.id=connection;
    if not destination.enabled or not destination.writes_enabled then raise exception 'Teamup writes are disabled for this calendar' using errcode='42501'; end if;
    desired := input->'details';
    if desired->>'all_day'='true' then
      if coalesce(desired->>'start_dt','') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(desired->>'end_dt','') !~ '^\d{4}-\d{2}-\d{2}$'
        or (desired->>'end_dt')::date < (desired->>'start_dt')::date then raise exception 'Enter a valid all-day date range'; end if;
    elsif coalesce(desired->>'all_day','')<>'false'
       or coalesce(desired->>'start_dt','') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$'
       or coalesce(desired->>'end_dt','') !~ '(Z|[+-][0-9]{2}:[0-9]{2})$'
       or (desired->>'end_dt')::timestamptz <= (desired->>'start_dt')::timestamptz then
      raise exception 'Enter a valid timed event range';
    end if;
    if coalesce(jsonb_array_length(desired->'subcalendar_ids'),0)=0 or
      not array(select jsonb_array_elements_text(desired->'subcalendar_ids')::integer) <@ destination.subcalendars then
      raise exception 'Choose configured destination sub-calendars';
    end if;
    if target is not null and connection<>e.calendar_id and input->>'confirmed' is distinct from 'true' then
      raise exception 'Confirm the move between master calendars.';
    end if;
    if e.visit_id is not null and (desired->>'all_day'='true' or coalesce(trim(desired->>'location'),'')='') then
      raise exception 'A linked CRM visit requires a time and site address.';
    end if;
    linked_client := e.client_id;
    if input ? 'client_id' then
      if e.client_id is not null and not public.can_read_client(e.client_id) then
        raise exception 'Client access required to change the link' using errcode='42501';
      end if;
      linked_client := (input->>'client_id')::uuid;
      if (e.visit_id is not null and linked_client is distinct from e.client_id) or
        (linked_client is not null and not public.can_read_client(linked_client)) then
        raise exception 'Client access required to change the link' using errcode='42501';
      end if;
    end if;
  else raise exception 'Unknown calendar action';
  end if;

  if target is null then
    insert into public.calendar_events(calendar_id,client_id,details) values(connection,linked_client,desired) returning id into target;
  elsif op='cancel' then
    update public.calendar_events set sync_status='Pending',revision=gen_random_uuid() where id=target;
  else
    update public.calendar_events set details=desired,client_id=linked_client,sync_status='Pending',revision=gen_random_uuid() where id=target;
  end if;
  insert into public.integration_jobs(kind,resource_id,payload) values('calendar-write',target,
    jsonb_build_object('calendar_id',coalesce(e.calendar_id,connection),'destination',connection,
      'operation',case when op='cancel' then 'cancel' when e.id is null then 'create' when e.calendar_id<>connection then 'move' else 'update' end));
  return target;
end $$;

create function public.queue_calendar_webhook(connection text,delivery text,items jsonb) returns void
language sql security definer set search_path=pg_catalog,public as $$
  with incoming as (
    insert into public.teamup_deliveries(calendar_id,id)
    select provider_id,delivery from public.calendar_connections where id=connection and enabled
    on conflict do nothing returning id
  )
  insert into public.integration_jobs(kind,resource_id,payload)
  select 'calendar-read',gen_random_uuid(),entry||jsonb_build_object('calendar_id',connection)
  from incoming cross join jsonb_array_elements(items) entry
$$;

create function public.queue_calendar_scans(connection text default null) returns integer
language plpgsql security definer set search_path=pg_catalog,public as $$
declare c public.calendar_connections; today date := (now() at time zone 'Asia/Manila')::date; queued integer:=0;
begin
  if (connection is not null or auth.uid() is not null) and public.employee_role_for_user() is distinct from 'Admin' then
    raise exception 'Administrator access required' using errcode='42501';
  end if;
  for c in select * from public.calendar_connections where enabled and
    ((connection is null and next_sync_at<=now()) or id=connection) for update skip locked loop
    if exists(select 1 from public.integration_jobs where kind='calendar-scan' and state in ('Queued','Running') and payload->>'calendar_id'=c.id) then continue; end if;
    insert into public.integration_jobs(kind,resource_id,payload)
      select 'calendar-scan',gen_random_uuid(),jsonb_build_object('calendar_id',c.id,'first_day',day::date,
        'last_day',least(day::date+6,today+c.future_days))
      from generate_series(today-c.past_days,today+c.future_days,interval '7 days') day;
    insert into public.integration_jobs(kind,resource_id,payload) values('calendar-scan',gen_random_uuid(),
      jsonb_build_object('calendar_id',c.id,'changed_since',extract(epoch from greatest(coalesce(c.last_sync_at,now())-interval '1 day',now()-interval '29 days'))::bigint));
    update public.calendar_connections set next_sync_at=now()+interval '30 minutes',sync_error=null where id=c.id;
    queued:=queued+1;
  end loop;
  return queued;
end $$;

create function public.claim_calendar_work() returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare j public.integration_jobs;
begin
  if not pg_try_advisory_xact_lock(hashtext('mirror calendar worker')) then return null; end if;
  if exists(select 1 from public.integration_jobs where kind like 'calendar-%' and state='Running' and lease_until>=now()) then return null; end if;
  select * into j from public.integration_jobs where kind like 'calendar-%'
    and ((state='Queued' and run_after<=now()) or (state='Running' and lease_until<now()))
    order by case kind when 'calendar-write' then 0 when 'calendar-read' then 1 else 2 end,created_at,id
    for update skip locked limit 1;
  if not found then return null; end if;
  update public.integration_jobs set state='Running',attempts=attempts+1,lease_token=gen_random_uuid(),lease_until=now()+interval '2 minutes'
    where id=j.id returning * into j;
  return to_jsonb(j)||jsonb_build_object('connection',(select to_jsonb(c) from public.calendar_connections c where c.id=j.payload->>'calendar_id'),
    'destination',(select to_jsonb(c) from public.calendar_connections c where c.id=j.payload->>'destination'),
    'event',(select to_jsonb(e) from public.calendar_events e where e.id=j.resource_id));
end $$;

create function public.checkpoint_calendar_write(job_id uuid,token uuid,progress jsonb) returns boolean
language sql security definer set search_path=pg_catalog,public as $$
  with updated as (
    update public.integration_jobs set payload=payload||progress where id=job_id and lease_token=token and state='Running'
      and lease_until>now() and kind='calendar-write' returning id
  ) select exists(select 1 from updated)
$$;

create function public.merge_calendar_event(connection text,remote jsonb) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare e public.calendar_events; legacy public.visits; external_id text := remote->>'id'; marker text := remote->>'remote_id'; 
begin
  if not exists(select 1 from public.calendar_connections where id=connection and enabled)
     or exists(select 1 from public.calendar_event_retired r where r.calendar_id=connection and r.teamup_id=external_id) then return; end if;
  select * into e from public.calendar_events where calendar_id=connection and teamup_id=external_id for update;
  if e.id is null then
    if remote->>'cancelled'='true' or remote->>'known_only'='true' then return; end if;
    -- A create or move can be visible to Teamup before its HTTP response reaches the worker.
    if marker is not null and exists(select 1 from public.integration_jobs j
      where j.kind='calendar-write' and j.state in ('Queued','Running','Error')
        and j.payload->>'destination'=connection and marker=('s4u-event-'||j.resource_id||'-'||j.id)) then return; end if;
    select v.* into legacy from public.visits v join public.calendar_connections c on c.provider_id=v.teamup_calendar_id
      where c.id=connection and v.teamup_id=external_id for update of v;
    if legacy.id is not null and legacy.sync_status<>'Synced' then return; end if;
    insert into public.calendar_events(calendar_id,teamup_id,version,client_id,visit_id,details,baseline,recurring,sync_status)
      values(connection,external_id,remote->>'version',legacy.client_id,legacy.id,remote->'details',remote->'details',
        (remote->>'recurring')::boolean,'Synced');
    return;
  end if;
  if e.sync_status<>'Synced' or (e.version is not distinct from (remote->>'version')
    and e.cancelled=(remote->>'cancelled')::boolean) then return; end if;
  update public.calendar_events set details=coalesce(remote->'details',details),
    baseline=coalesce(remote->'details',baseline),version=coalesce(remote->>'version',version),
    recurring=coalesce((remote->>'recurring')::boolean,recurring),cancelled=(remote->>'cancelled')::boolean,
    revision=gen_random_uuid() where id=e.id;
end $$;

create function public.project_calendar_visit() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.visit_id is null or new.sync_status<>'Synced' then return new; end if;
  if new.cancelled then
    update public.visits set status='Cancelled' where id=new.visit_id and status<>'Cancelled';
  elsif not new.recurring and coalesce(new.details->>'all_day','false')='false'
    and (new.details->>'end_dt')::timestamptz>(new.details->>'start_dt')::timestamptz then
    update public.visits set teamup_version=new.version,teamup_id=new.teamup_id,
      teamup_calendar_id=(select provider_id from public.calendar_connections where id=new.calendar_id),
      status='Scheduled',starts_at=(new.details->>'start_dt')::timestamptz,ends_at=(new.details->>'end_dt')::timestamptz,
      address=new.details->>'location',notes=new.details->>'notes',remote_title=new.details->>'title',remote_engineer=new.details->>'who',
      calendar_ids=array(select jsonb_array_elements_text(new.details->'subcalendar_ids')::integer),
      engineer=coalesce((select min(id::text)::uuid from public.employees where role='Engineer' and active
        and lower(name)=lower(new.details->>'who') having count(*)=1),engineer)
    where id=new.visit_id;
  end if;
  return new;
end $$;
create trigger project_calendar_visit after insert or update on public.calendar_events for each row execute function public.project_calendar_visit();

create function public.finish_calendar_work(job_id uuid,token uuid,outcome jsonb) returns boolean
language plpgsql security definer set search_path=pg_catalog,public as $$
declare j public.integration_jobs; c text; remote jsonb; reason text := outcome->>'error'; next_state text;
begin
  select * into j from public.integration_jobs where id=job_id and lease_token=token and state='Running'
    and lease_until>now() and kind like 'calendar-%' for update;
  if not found then return false; end if;
  c := j.payload->>'calendar_id';
  next_state := case when reason is null then 'Done' when j.attempts>=4 or outcome->>'terminal'='true' then 'Error' else 'Queued' end;
  update public.integration_jobs set state=next_state,error=reason,lease_token=null,lease_until=null,
    run_after=now()+make_interval(secs=>15*(2^least(j.attempts,6))::integer),
    payload=case when outcome->>'clear_create'='true' then payload-'create_attempted' else payload end where id=j.id;

  if j.kind='calendar-write' then
    if reason is not null then
      update public.calendar_events set sync_status=case when next_state='Error' then 'Failed' else 'Pending' end,
        sync_error=reason,conflict=outcome->'conflict',revision=gen_random_uuid() where id=j.resource_id;
    else
      remote := outcome->'event';
      if j.payload->>'operation'='move' then
        insert into public.calendar_event_retired(calendar_id,teamup_id)
          select calendar_id,teamup_id from public.calendar_events where id=j.resource_id on conflict do nothing;
      end if;
      update public.calendar_events set calendar_id=j.payload->>'destination',
        teamup_id=coalesce(remote->>'id',teamup_id),version=coalesce(remote->>'version',version),
        details=coalesce(remote->'details',details),baseline=coalesce(remote->'details',baseline),
        cancelled=j.payload->>'operation'='cancel',sync_status='Synced',sync_error=null,conflict=null,
        revision=gen_random_uuid() where id=j.resource_id;
    end if;
  elsif reason is null then
    for remote in select value from jsonb_array_elements(coalesce(outcome->'events','[]')) loop
      perform public.merge_calendar_event(c,remote);
    end loop;
    if outcome ? 'removed' then
      perform public.merge_calendar_event(c,jsonb_build_object('id',outcome->>'removed','cancelled',true));
    end if;
    if outcome ? 'check_deletions' then
      insert into public.integration_jobs(kind,resource_id,payload)
        select 'calendar-read',gen_random_uuid(),jsonb_build_object('calendar_id',c,'remote_id',value,'removed',true)
        from jsonb_array_elements_text(outcome->'check_deletions');
    end if;
  end if;

  if j.kind='calendar-scan' then
    if next_state='Error' then update public.calendar_connections set sync_error=reason where id=c;
    elsif next_state='Done' and not exists(select 1 from public.integration_jobs where kind='calendar-scan'
      and state in ('Queued','Running') and payload->>'calendar_id'=c) then
      update public.calendar_connections set last_sync_at=now() where id=c and sync_error is null;
    end if;
  elsif j.kind='calendar-read' and next_state='Error' then
    update public.calendar_connections set sync_error=reason where id=c;
  end if;
  return true;
end $$;

alter function public.crm_write(text,jsonb) rename to crm_write_before_calendar_mirror;
revoke execute on function public.crm_write_before_calendar_mirror(text,jsonb) from authenticated;
create function public.crm_write(op text,p jsonb) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v uuid;
begin
  if public.employee_role_for_user() is null then raise exception 'Employee access required' using errcode='42501'; end if;
  if op in ('visit','cancel_visit','retry_visit','reconcile','retry') and p ? 'id' then
    v := (p->>'id')::uuid;
    if op='retry' and exists(select 1 from public.integration_jobs where id=v and kind like 'calendar-%') then
      raise exception 'Retry mirrored events from the Calendars screen';
    end if;
    if op='retry' then select resource_id into v from public.integration_jobs where id=v and kind='teamup'; end if;
    perform 1 from public.visits where id=v for update;
    if exists(select 1 from public.calendar_events where visit_id=v) then
      raise exception 'Use the Calendars screen to edit this mirrored Teamup event';
    end if;
  end if;
  return public.crm_write_before_calendar_mirror(op,p);
end $$;
revoke execute on function public.crm_write(text,jsonb) from public,anon;
grant execute on function public.crm_write(text,jsonb) to authenticated;

revoke execute on function public.calendar_access(text,boolean), public.calendar_snapshot(text,text,uuid),
  public.calendar_setup(text,jsonb),public.calendar_action(text,jsonb,boolean),public.queue_calendar_scans(text),
  public.queue_calendar_webhook(text,text,jsonb),public.claim_calendar_work(),public.checkpoint_calendar_write(uuid,uuid,jsonb),
  public.finish_calendar_work(uuid,uuid,jsonb),public.merge_calendar_event(text,jsonb) from public,anon,authenticated;
grant execute on function public.calendar_snapshot(text,text,uuid),public.calendar_setup(text,jsonb),
  public.calendar_action(text,jsonb,boolean),public.queue_calendar_scans(text),public.calendar_access(text,boolean) to authenticated;
grant execute on function public.queue_calendar_scans(text),public.queue_calendar_webhook(text,text,jsonb),
  public.claim_calendar_work(),public.checkpoint_calendar_write(uuid,uuid,jsonb),
  public.finish_calendar_work(uuid,uuid,jsonb) to service_role;
grant select on public.calendar_connections to service_role;

alter policy activity_read on public.activity using (
  public.employee_role_for_user()='Admin' or
    (public.employee_role_for_user()<>'Engineer' and client_id is not null and public.can_read_client(client_id)
      and (entity<>'calendar_events' or public.calendar_access(changes#>>'{calendar_id,to}',false)))
);
