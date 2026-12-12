create table public.client_drive_jobs (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients,
  file_id uuid references public.files,
  drive_id text unique check (drive_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  state text not null default 'Pending' check (state in ('Pending','Running','Archived','Review')),
  attempts integer not null default 0,
  run_after timestamptz not null default now(),
  lease_until timestamptz,
  lease_token uuid,
  error text
);
create unique index client_drive_once_per_folder on public.client_drive_jobs(client_id) where file_id is null;
create unique index client_drive_once_per_file on public.client_drive_jobs(file_id) where file_id is not null;
create index client_drive_ready on public.client_drive_jobs(run_after) where state in ('Pending','Running');

alter table public.client_drive_jobs enable row level security;
revoke all on public.client_drive_jobs from public,anon,authenticated;
grant all on public.client_drive_jobs to service_role;

create function public.queue_client_drive() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if tg_table_name='clients' then
    insert into public.client_drive_jobs(client_id) values(new.id) on conflict do nothing;
  elsif new.available and new.client_id is not null then
    insert into public.client_drive_jobs(client_id) values(new.client_id) on conflict do nothing;
    insert into public.client_drive_jobs(client_id,file_id) values(new.client_id,new.id) on conflict do nothing;
  end if;
  return new;
end $$;

create trigger client_drive_on_create after insert on public.clients
for each row execute function public.queue_client_drive();
create trigger client_drive_on_upload after insert or update of available,client_id on public.files
for each row execute function public.queue_client_drive();

create function public.client_drive_claim() returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare j public.client_drive_jobs;
begin
  perform pg_advisory_xact_lock(hashtext('client_drive_claim'));
  if exists(select 1 from public.client_drive_jobs where state='Running' and lease_until>now()) then return null; end if;
  select q.* into j from public.client_drive_jobs q
  where ((q.state='Pending' and q.run_after<=now()) or (q.state='Running' and q.lease_until<=now()))
    and (q.file_id is null or exists(select 1 from public.client_drive_jobs folder
      where folder.client_id=q.client_id and folder.file_id is null and folder.state='Archived'))
  order by q.run_after,q.id limit 1 for update of q skip locked;
  if not found then return null; end if;
  update public.client_drive_jobs set state='Running',attempts=attempts+1,
    lease_until=now()+interval '5 minutes',lease_token=gen_random_uuid()
  where id=j.id returning * into j;
  return (select jsonb_build_object('id',j.id,'client_id',j.client_id,'lease_token',j.lease_token,'drive_id',j.drive_id,
    'folder_id',m.client_folder_id,'isb',c.isb,'name',c.name,'file_id',j.file_id,
    'file',case when f.available and f.client_id=j.client_id then
      jsonb_build_object('name',f.name,'size',f.size_bytes,'key',f.object_key) end)
    from public.clients c left join public.field_drive_folders m on m.client_id=c.id
    left join public.files f on f.id=j.file_id where c.id=j.client_id);
end $$;

create function public.client_drive_reserve(job uuid, lease uuid, item text) returns boolean
language sql security definer set search_path=pg_catalog,public as $$
  with saved as (update public.client_drive_jobs set drive_id=item where id=job and lease_token=lease
    and state='Running' and lease_until>now() and (drive_id is null or drive_id=item) returning 1)
  select exists(select 1 from saved)
$$;

create function public.client_drive_finish(job uuid, lease uuid, outcome text, detail text, folder text) returns boolean
language plpgsql security definer set search_path=pg_catalog,public as $$
declare j public.client_drive_jobs;
begin
  select * into j from public.client_drive_jobs where id=job and lease_token=lease and state='Running' and lease_until>now() for update;
  if not found then return false; end if;
  if outcome='Archived' and j.file_id is null then
    insert into public.field_drive_folders(client_id,client_folder_id) values(j.client_id,folder) on conflict do nothing;
    if not exists(select 1 from public.field_drive_folders where client_id=j.client_id and client_folder_id=folder) then
      outcome := 'Review';
      detail := 'The client Drive mapping changed. Verify the folder before retrying.';
    end if;
  end if;
  update public.client_drive_jobs set state=case when outcome='Pending' and attempts>=8 then 'Review' else outcome end,
    error=left(detail,350),run_after=now()+interval '2 minutes'*least(attempts,15),lease_until=null,lease_token=null where id=j.id;
  return true;
end $$;

create function public.client_drive_status(client uuid) returns jsonb
language sql stable security definer set search_path=pg_catalog,public as $$
  select jsonb_build_object('state',coalesce(j.state,'Archived'),'folder',m.client_folder_id,
    'error',case when public.employee_role_for_user()='Admin' then coalesce(j.error,
      (select f.error from public.client_drive_jobs f where f.client_id=client and f.file_id is not null and f.state='Review' limit 1)) end,
    'pending', (select count(*) from public.client_drive_jobs f where f.client_id=client and f.file_id is not null and f.state in ('Pending','Running')),
    'review', (select count(*) from public.client_drive_jobs f where f.client_id=client and f.file_id is not null and f.state='Review'))
  from public.clients c left join public.client_drive_jobs j on j.client_id=c.id and j.file_id is null
    left join public.field_drive_folders m on m.client_id=c.id
  where c.id=client and public.can_read_client(c.id) and (j.id is not null or m.client_id is not null)
$$;

create function public.client_drive_retry(client uuid) returns boolean
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if public.employee_role_for_user() is distinct from 'Admin' then raise exception 'Admin access required' using errcode='42501'; end if;
  update public.client_drive_jobs set state='Pending',attempts=0,run_after=now(),error=null
    where client_id=client and state='Review';
  return found;
end $$;

revoke execute on function public.queue_client_drive(), public.client_drive_claim(), public.client_drive_reserve(uuid,uuid,text),
  public.client_drive_finish(uuid,uuid,text,text,text), public.client_drive_status(uuid), public.client_drive_retry(uuid) from public,anon,authenticated;
grant execute on function public.client_drive_claim(), public.client_drive_reserve(uuid,uuid,text),
  public.client_drive_finish(uuid,uuid,text,text,text) to service_role;
grant execute on function public.client_drive_status(uuid), public.client_drive_retry(uuid) to authenticated;
