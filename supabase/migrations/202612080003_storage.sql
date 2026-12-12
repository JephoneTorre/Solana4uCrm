insert into storage.buckets(id,name,public,file_size_limit)
values('crm-files','crm-files',false,26214400)
on conflict (id) do update set public=false,file_size_limit=excluded.file_size_limit;

create policy crm_upload on storage.objects for insert to authenticated with check (
  bucket_id='crm-files' and exists (
    select 1 from public.files f where f.object_key=objects.name and f.uploader=auth.uid() and not f.available
  )
);
create policy crm_download on storage.objects for select to authenticated using (
  bucket_id='crm-files' and exists (
    select 1 from public.files f where f.object_key=objects.name and f.available
  )
);

create function public.recover_uploads() returns integer
language plpgsql security definer set search_path=pg_catalog,public as $$
declare item record; recovered integer := 0;
begin
  for item in select f.id,f.uploader from public.files f join storage.objects o on o.name=f.object_key and o.bucket_id='crm-files'
    where not f.available and (o.metadata->>'size')::bigint=f.size_bytes limit 50
  loop
    perform public.finalize_file(item.id,item.uploader);
    recovered := recovered+1;
  end loop;
  return recovered;
end $$;
revoke execute on function public.recover_uploads() from public,anon,authenticated;
grant execute on function public.recover_uploads() to service_role;
