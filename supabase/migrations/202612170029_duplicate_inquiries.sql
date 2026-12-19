create index inquiries_by_client on public.inquiries(client_id) where client_id is not null;

create function public.prevent_duplicate_inquiry() returns trigger
language plpgsql set search_path=pg_catalog,public as $$
declare
  inquiry_name text := lower(btrim(regexp_replace(new.draft->>'name','[[:space:]]+',' ','g')));
begin
  if new.client_id is null or nullif(inquiry_name,'') is null then return new; end if;

  -- Serialize inquiry submissions for the same client ID.
  perform id from public.clients where id=new.client_id for no key update;
  if exists (
    select 1 from public.inquiries i where i.client_id=new.client_id and i.id<>new.id
      and lower(btrim(regexp_replace(i.draft->>'name','[[:space:]]+',' ','g')))=inquiry_name
  ) then
    raise exception 'An inquiry with this client name and ID already exists.';
  end if;
  return new;
end $$;

revoke execute on function public.prevent_duplicate_inquiry() from public,anon,authenticated;
create trigger prevent_duplicate_inquiry before insert or update of client_id,draft on public.inquiries
for each row execute function public.prevent_duplicate_inquiry();
