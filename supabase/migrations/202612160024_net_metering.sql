create table public.net_metering_applications (
  client_id uuid primary key references public.clients(id) on delete cascade,
  status text not null default 'To prepare' check (status in ('To prepare','Ongoing · OBO','Ongoing · Utility','Pending','Done')),
  phase integer not null default 1 check (phase between 1 and 4),
  pending_reason text not null default '' check (char_length(pending_reason)<=500),
  check (status<>'Pending' or char_length(btrim(pending_reason))>0)
);

create table public.net_metering_requirements (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.net_metering_applications(client_id) on delete cascade,
  phase integer not null check (phase between 1 and 4),
  label text not null check (char_length(btrim(label)) between 1 and 160),
  status text not null default 'Needed' check (status in ('Needed','Requested','Received')),
  file_id uuid references public.files(id) on delete set null,
  created_at timestamptz not null default now()
);
create index net_metering_requirements_client on public.net_metering_requirements(client_id,phase,created_at);

create table public.net_metering_reminders (
  task_id uuid primary key references public.tasks(id) on delete cascade,
  client_id uuid not null references public.net_metering_applications(client_id) on delete cascade,
  phase integer not null check (phase between 1 and 4),
  created_at timestamptz not null default now()
);
create index net_metering_reminders_client on public.net_metering_reminders(client_id,phase,created_at);

alter table public.net_metering_applications enable row level security;
alter table public.net_metering_requirements enable row level security;
alter table public.net_metering_reminders enable row level security;
revoke all on public.net_metering_applications,public.net_metering_requirements,public.net_metering_reminders from public,anon,authenticated;
grant select on public.net_metering_applications,public.net_metering_requirements,public.net_metering_reminders to authenticated;
create policy net_metering_application_read on public.net_metering_applications for select to authenticated using (public.can_read_client(client_id));
create policy net_metering_requirement_read on public.net_metering_requirements for select to authenticated using (public.can_read_client(client_id));
create policy net_metering_reminder_read on public.net_metering_reminders for select to authenticated using (public.can_read_client(client_id));

create function public.net_metering_board(target uuid default null) returns jsonb
language sql stable security invoker set search_path=pg_catalog,public as $$
  select coalesce(jsonb_agg(to_jsonb(a)||jsonb_build_object(
    'requirements',coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'phase',r.phase,'label',r.label,
      'status',r.status,'file_id',r.file_id) order by r.created_at,r.id)
      from public.net_metering_requirements r where r.client_id=a.client_id),'[]'),
    'reminders',coalesce((select jsonb_agg(jsonb_build_object('task_id',r.task_id,'phase',r.phase,'created_at',r.created_at,
      'task',case when t.id is not null then jsonb_build_object('assignee',t.assignee,'status',t.status,'due_date',t.due_date,'next_check',t.next_check) end)
      order by r.created_at desc,r.task_id)
      from public.net_metering_reminders r left join public.tasks t on t.id=r.task_id where r.client_id=a.client_id),'[]')
  ) order by a.client_id),'[]')
  from public.net_metering_applications a where target is null or a.client_id=target
$$;

create function public.net_metering_write(op text, input jsonb) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  client uuid := (input->>'client_id')::uuid;
  phase_number integer := (input->>'phase')::integer;
  file uuid := (input->>'file_id')::uuid;
  employee uuid := (input->>'assignee')::uuid;
  task uuid;
  application public.net_metering_applications;
  phase_name text;
  outstanding text;
  due date := (input->>'due_date')::date;
begin
  if public.employee_role_for_user() is null or client is null or not public.can_read_client(client)
    or not exists(select 1 from public.clients where id=client) then
    raise exception 'Client access required' using errcode='42501';
  end if;
  if op='create' then
    insert into public.net_metering_applications(client_id) values(client) on conflict do nothing;
    return client;
  end if;

  select * into application from public.net_metering_applications where client_id=client for update;
  if not found then raise exception 'Add this client to the net metering board first.'; end if;
  case op
  when 'move' then
    update public.net_metering_applications set status=input->>'status',
      pending_reason=case when input->>'status'='Pending' then coalesce(btrim(input->>'pending_reason'),'') else '' end
    where client_id=client;
  when 'advance' then
    if phase_number is distinct from application.phase or application.phase=4 then
      raise exception 'The handoff has changed. Refresh the board and try again.';
    end if;
    update public.net_metering_applications set phase=phase+1 where client_id=client;
  when 'requirement' then
    if file is not null and not exists(select 1 from public.files where id=file and client_id=client and available) then
      raise exception 'Choose an available file from this client.' using errcode='42501';
    end if;
    if input->>'id' is null then
      insert into public.net_metering_requirements(client_id,phase,label,status,file_id)
      values(client,phase_number,btrim(input->>'label'),input->>'status',file);
    else
      update public.net_metering_requirements set label=btrim(input->>'label'),status=input->>'status',file_id=file
      where id=(input->>'id')::uuid and client_id=client and phase=phase_number;
      if not found then raise exception 'This requirement is no longer available in the selected phase.'; end if;
    end if;
  when 'remind' then
    phase_name := case phase_number when 1 then 'Contract signing' when 2 then 'Installation team'
      when 3 then 'Energize and turnover' when 4 then 'Net metering department' end;
    if phase_name is null or due is null then raise exception 'Choose a phase and a due date.'; end if;
    if public.employee_role_for_user()='Engineer' then
      raise exception 'Task assignment access required' using errcode='42501';
    end if;
    select t.id into task from public.net_metering_reminders r join public.tasks t on t.id=r.task_id
      where r.client_id=client and r.phase=phase_number and t.assignee=employee and t.status<>'Done'
      order by r.created_at desc limit 1;
    if found then raise exception 'This assignee already has an open reminder for this phase.'; end if;
    select string_agg(r.label,', ' order by r.phase,r.created_at,r.id) into outstanding
      from public.net_metering_requirements r where r.client_id=client and r.phase<=phase_number and r.status<>'Received';
    task := public.crm_write('task',jsonb_build_object('client_id',client,'assignee',employee,'due_date',due,
      'title',left('Net metering · '||phase_name||' · '||coalesce('Collect: '||outstanding,'Follow up on required paperwork'),300)));
    insert into public.net_metering_reminders(task_id,client_id,phase) values(task,client,phase_number);
  else
    raise exception 'Unknown net metering action.';
  end case;
  return client;
end $$;

revoke execute on function public.net_metering_board(uuid),public.net_metering_write(text,jsonb) from public,anon;
grant execute on function public.net_metering_board(uuid),public.net_metering_write(text,jsonb) to authenticated;
