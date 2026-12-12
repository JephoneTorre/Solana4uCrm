create type public.employee_role as enum ('Admin','Sales/Intake','Dispatch','Engineer');
create type public.lead_stage as enum ('Inquiry','Site Assessment','Proposal','Follow-up','Follow-up Visit','Closed Won','Closed Lost');
create type public.task_status as enum ('To Do','In Progress','Pending','Done');
create table public.crm_settings (
  singleton boolean primary key default true check (singleton),
  isb_pattern text not null, teamup_calendars integer[] not null
);
alter table public.crm_settings enable row level security;
revoke all on public.crm_settings from anon,authenticated;
grant all on public.crm_settings to service_role;

create table public.employees (
  id uuid primary key references auth.users(id), email text unique not null check (email=lower(email)),
  name text not null, role public.employee_role not null, active boolean not null default true
);
create table public.clients (
  id uuid primary key default gen_random_uuid(), isb text not null check (isb=trim(isb) and length(isb) between 1 and 64),
  name text not null, contact text not null default '', address text not null default '',
  interest text not null default '', stage public.lead_stage not null default 'Inquiry',
  owner uuid references public.employees, next_action text not null default '', archive_folder text,
  created_at timestamptz not null default now()
);
create unique index clients_isb_unique on public.clients(lower(isb));
create unique index clients_archive_folder_unique on public.clients(lower(archive_folder)) where archive_folder is not null;
create index clients_name on public.clients(lower(name) text_pattern_ops);
create index clients_address on public.clients(lower(address) text_pattern_ops);
create index clients_pipeline on public.clients(stage,owner);
create table public.inquiries (
  id uuid primary key default gen_random_uuid(), client_id uuid references public.clients,
  source text not null check (source in ('Messenger','Phone','Walk-in')),
  raw_text text not null default '', draft jsonb not null, reviewed_by uuid not null references public.employees,
  created_at timestamptz not null default now()
);
create table public.tasks (
  id uuid primary key default gen_random_uuid(), client_id uuid not null references public.clients,
  title text not null, assignee uuid not null references public.employees,
  status public.task_status not null default 'To Do', due_date date, pending_reason text, next_check date,
  check (status <> 'Pending' or (length(trim(coalesce(pending_reason,'')))>0 and next_check is not null))
);
create index tasks_due on public.tasks(coalesce(next_check,due_date)) where status <> 'Done';
create index tasks_assignment on public.tasks(assignee,client_id);
create table public.visits (
  id uuid primary key default gen_random_uuid(), client_id uuid not null references public.clients,
  kind text not null check (kind in ('Site Assessment','Follow-up Visit')),
  engineer uuid not null references public.employees, calendar_ids integer[] not null check (cardinality(calendar_ids)>0),
  starts_at timestamptz not null, ends_at timestamptz not null check (ends_at>starts_at),
  address text not null, notes text not null default '', teamup_id text unique, teamup_version text,
  remote_title text, remote_engineer text,
  status text not null default 'Scheduled' check (status in ('Scheduled','Cancelled')),
  sync_status text not null default 'Queued' check (sync_status in ('Queued','Synced','Error')),
  sync_error text, assessment jsonb
);
create index visits_schedule on public.visits(starts_at) where status='Scheduled';
create index visits_assignment on public.visits(engineer,client_id);
create table public.files (
  id uuid primary key default gen_random_uuid(), client_id uuid not null references public.clients,
  uploader uuid not null references public.employees, name text not null, object_key text not null unique,
  size_bytes integer not null check (size_bytes between 1 and 26214400), available boolean not null default false,
  archive_status text not null default 'Pending' check (archive_status in ('Pending','Saved locally','Error')),
  archived_path text, created_at timestamptz not null default now()
);
create table public.proposals (
  id uuid primary key default gen_random_uuid(), client_id uuid not null references public.clients,
  title text not null, amount numeric(14,2) check (amount >= 0), status text not null
    check (status in ('Draft','Sent','Accepted','Declined')), notes text not null default '',
  created_at timestamptz not null default now()
);
create table public.activity (
  id bigint generated always as identity primary key, client_id uuid references public.clients,
  actor uuid references public.employees, entity text not null, action text not null,
  entity_id uuid not null, changes jsonb not null, created_at timestamptz not null default now()
);
create index activity_client on public.activity(client_id,created_at desc);
create table public.integration_jobs (
  id uuid primary key default gen_random_uuid(), kind text not null check (kind in ('archive','teamup','inbound')),
  resource_id uuid not null, payload jsonb not null default '{}',
  state text not null default 'Queued' check (state in ('Queued','Running','Done','Error')),
  attempts integer not null default 0, run_after timestamptz not null default now(),
  lease_until timestamptz, lease_token uuid, error text, created_at timestamptz not null default now()
);
create index jobs_ready on public.integration_jobs(kind,run_after,created_at) where state in ('Queued','Running');
create unique index one_outbound_job on public.integration_jobs(kind,resource_id)
  where kind in ('archive','teamup') and state in ('Queued','Running');
create table public.teamup_deliveries (id text primary key, received_at timestamptz not null default now());
alter table public.teamup_deliveries enable row level security;
revoke all on public.teamup_deliveries from anon,authenticated;

create function public.employee_role_for_user() returns public.employee_role
language sql stable security definer set search_path=pg_catalog,public as $$
  select e.role from public.employees e join auth.users u on u.id=e.id and lower(u.email)=e.email where e.id=auth.uid() and e.active
$$;
create function public.can_read_client(target uuid) returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select coalesce(public.employee_role_for_user()<>'Engineer',false) or
    (public.employee_role_for_user()='Engineer' and (
      exists(select 1 from public.clients where id=target and owner=auth.uid()) or
      exists(select 1 from public.visits where client_id=target and engineer=auth.uid()) or
      exists(select 1 from public.tasks where client_id=target and assignee=auth.uid())
    ))
$$;

alter table public.employees enable row level security;
alter table public.clients enable row level security;
alter table public.inquiries enable row level security;
alter table public.tasks enable row level security;
alter table public.visits enable row level security;
alter table public.files enable row level security;
alter table public.proposals enable row level security;
alter table public.activity enable row level security;
alter table public.integration_jobs enable row level security;
revoke all on public.employees,public.clients,public.inquiries,public.tasks,public.visits,public.files,public.proposals,public.activity,public.integration_jobs from anon,authenticated;
grant select on public.employees,public.clients,public.inquiries,public.tasks,public.visits,public.files,public.proposals,public.activity,public.integration_jobs to authenticated;
grant all on public.employees,public.clients,public.inquiries,public.tasks,public.visits,public.files,public.proposals,public.activity,public.integration_jobs to service_role;
create policy employee_read on public.employees for select to authenticated using (
  public.employee_role_for_user()='Admin' or (public.employee_role_for_user() is not null and active)
);
create policy client_read on public.clients for select to authenticated using (public.can_read_client(id));
create policy inquiry_read on public.inquiries for select to authenticated using (public.employee_role_for_user()<>'Engineer' and (client_id is null or public.can_read_client(client_id)));
create policy task_read on public.tasks for select to authenticated using (public.can_read_client(client_id) and (public.employee_role_for_user()<>'Engineer' or assignee=auth.uid()));
create policy visit_read on public.visits for select to authenticated using (public.can_read_client(client_id) and (public.employee_role_for_user()<>'Engineer' or engineer=auth.uid()));
create policy file_read on public.files for select to authenticated using (public.can_read_client(client_id) and (available or uploader=auth.uid()));
create policy proposal_read on public.proposals for select to authenticated using (public.can_read_client(client_id));
create policy activity_read on public.activity for select to authenticated using (
  public.employee_role_for_user()='Admin' or (public.employee_role_for_user()<>'Engineer' and public.can_read_client(client_id) and client_id is not null)
);
create policy job_read on public.integration_jobs for select to authenticated using (public.employee_role_for_user()='Admin');

create function public.record_change() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare item jsonb := to_jsonb(new); previous jsonb := coalesce(to_jsonb(old),'{}'); difference jsonb;
begin
  select jsonb_object_agg(key,jsonb_build_object('from',previous->key,'to',value)) into difference
    from jsonb_each(item) where previous->key is distinct from value
    and key not in ('raw_text','draft','assessment','object_key');
  if difference is not null then
    insert into public.activity(client_id,actor,entity,action,entity_id,changes)
    values (case when tg_table_name='clients' then new.id else (item->>'client_id')::uuid end,
      (select id from public.employees where id=auth.uid()),tg_table_name,lower(tg_op),new.id,difference);
  end if;
  return new;
end $$;
create trigger client_activity after insert or update on public.clients for each row execute function public.record_change();
create trigger inquiry_activity after insert or update on public.inquiries for each row execute function public.record_change();
create trigger task_activity after insert or update on public.tasks for each row execute function public.record_change();
create trigger visit_activity after insert or update on public.visits for each row execute function public.record_change();
create trigger file_activity after insert or update on public.files for each row execute function public.record_change();
create trigger proposal_activity after insert or update on public.proposals for each row execute function public.record_change();
create trigger employee_activity after insert or update on public.employees for each row execute function public.record_change();

create function public.crm_calendars() returns integer[]
language sql stable security definer set search_path=pg_catalog,public as $$
  select coalesce((select teamup_calendars from public.crm_settings where public.employee_role_for_user() is not null),'{}'::integer[])
$$;
create function public.crm_snapshot() returns jsonb language sql stable security invoker set search_path=pg_catalog,public as $$
  select jsonb_build_object(
    'calendarIds',public.crm_calendars(),
    'employees',coalesce((select jsonb_agg(e order by e.name) from public.employees e),'[]'),
    'clients',coalesce((select jsonb_agg(c order by c.created_at desc) from public.clients c),'[]'),
    'inquiries',coalesce((select jsonb_agg(i order by i.created_at desc) from public.inquiries i),'[]'),
    'tasks',coalesce((select jsonb_agg(t order by coalesce(t.next_check,t.due_date)) from public.tasks t),'[]'),
    'visits',coalesce((select jsonb_agg(v order by v.starts_at) from public.visits v),'[]'),
    'files',coalesce((select jsonb_agg(f order by f.created_at desc) from public.files f),'[]'),
    'proposals',coalesce((select jsonb_agg(p order by p.created_at desc) from public.proposals p),'[]'),
    'activity',coalesce((select jsonb_agg(a order by a.created_at desc,a.id desc) from
       (select * from public.activity order by created_at desc,id desc limit 100) a),'[]'),
    'jobs',coalesce((select jsonb_agg(j order by j.created_at desc) from
       (select id,kind,state,error,attempts,resource_id,created_at from public.integration_jobs where state <> 'Done'
        order by created_at desc limit 100) j),'[]')
  )
$$;

revoke execute on function public.crm_snapshot(),public.crm_calendars(),public.employee_role_for_user(),public.can_read_client(uuid) from public,anon;
grant execute on function public.crm_snapshot(),public.crm_calendars(),public.employee_role_for_user(),public.can_read_client(uuid) to authenticated,service_role;
