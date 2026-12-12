alter table public.files alter column client_id drop not null;
alter table public.files add column inquiry_id uuid references public.inquiries(id);
alter table public.files add constraint file_has_record check (client_id is not null or inquiry_id is not null);
create index files_by_inquiry on public.files(inquiry_id) where inquiry_id is not null;

drop policy file_read on public.files;
create policy file_read on public.files for select to authenticated using (
  (available or uploader=auth.uid()) and (
    (client_id is not null and public.can_read_client(client_id)) or
    (client_id is null and inquiry_id is not null and public.employee_role_for_user()<>'Engineer')
  )
);

create function public.prepare_inquiry_file(target uuid,file_name text,file_size integer) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  who uuid := auth.uid();
  employee_role public.employee_role := public.employee_role_for_user();
  inquiry public.inquiries;
  file_id uuid := gen_random_uuid();
begin
  if employee_role is null or employee_role='Engineer' then raise exception 'Intake access required' using errcode='42501'; end if;
  select * into inquiry from public.inquiries where id=target for share;
  if not found then raise exception 'Inquiry unavailable'; end if;
  if file_name is null or length(trim(file_name)) not between 1 and 200 or file_name ~ '[[:cntrl:]]' then
    raise exception 'Enter a valid attachment name';
  end if;
  insert into public.files(id,client_id,inquiry_id,uploader,name,object_key,size_bytes)
    values(file_id,inquiry.client_id,target,who,file_name,target::text||'/'||file_id::text,file_size);
  return file_id;
end $$;
revoke execute on function public.prepare_inquiry_file(uuid,text,integer) from public,anon;
grant execute on function public.prepare_inquiry_file(uuid,text,integer) to authenticated;

create function public.link_inquiry_files() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if new.client_id is not null and old.client_id is distinct from new.client_id then
    with attached as (
      update public.files set client_id=new.client_id where inquiry_id=new.id returning id,available
    )
    insert into public.integration_jobs(kind,resource_id) select 'archive',id from attached where available;
  end if;
  return new;
end $$;
revoke execute on function public.link_inquiry_files() from public,anon,authenticated;
create trigger link_inquiry_files after update of client_id on public.inquiries for each row execute function public.link_inquiry_files();

create or replace function public.finalize_file(target uuid, employee uuid) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare f public.files;
begin
  select * into f from public.files where id=target and uploader=employee for update;
  if not found then raise exception 'Upload unavailable'; end if;
  if not f.available then
    if f.client_id is not null then
      insert into public.integration_jobs(kind,resource_id) values('archive',target);
    end if;
    update public.files set available=true where id=target;
    insert into public.activity(client_id,actor,entity,action,entity_id,changes)
    values(f.client_id,employee,'files','uploaded',target,'{}');
  end if;
  return target;
end $$;
