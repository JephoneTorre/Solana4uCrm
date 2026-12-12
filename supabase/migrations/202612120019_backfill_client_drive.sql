-- Queue clients and finalized uploads that predate the Drive triggers.
insert into public.client_drive_jobs(client_id)
select id from public.clients
on conflict do nothing;

insert into public.client_drive_jobs(client_id,file_id)
select client_id,id from public.files
where client_id is not null and available
on conflict do nothing;
