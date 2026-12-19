alter function public.crm_write(text,jsonb) rename to crm_write_before_inquiry_directory;
revoke execute on function public.crm_write_before_inquiry_directory(text,jsonb) from authenticated;

create function public.crm_write(op text,p jsonb) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  inquiry_name text := lower(btrim(regexp_replace(p#>>'{draft,name}','[[:space:]]+',' ','g')));
  client_key text := nullif(public.field_isb_key(p->>'isb'),'');
  duplicate_id text;
begin
  if op='inquiry' and p->>'approved'='true' and nullif(inquiry_name,'') is not null
    and public.employee_role_for_user()<>'Engineer' then
    select card->>'isb' into duplicate_id
    from jsonb_array_elements(public.client_directory()->'cards') card
    where lower(btrim(regexp_replace(card->>'name','[[:space:]]+',' ','g')))=inquiry_name
      and (client_key is null or public.field_isb_key(card->>'isb')=client_key)
      and (p->>'id' is null or card->>'id' is null)
    limit 1;

    if duplicate_id is not null then
      if client_key is null then
        raise exception 'A client with this name already exists (%). Verify the assigned client ID before saving.', duplicate_id;
      end if;
      raise exception 'A client with this name and ID already exists (%).', duplicate_id;
    end if;
  end if;
  return public.crm_write_before_inquiry_directory(op,p);
end $$;

revoke execute on function public.crm_write(text,jsonb) from public,anon;
grant execute on function public.crm_write(text,jsonb) to authenticated;
notify pgrst, 'reload schema';
