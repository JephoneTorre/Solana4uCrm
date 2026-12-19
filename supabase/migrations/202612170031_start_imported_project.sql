create function public.start_imported_project(target_isb text,client_name text,target_stage public.lead_stage,requested boolean) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  actor_role public.employee_role := public.employee_role_for_user();
  client_key text := public.field_isb_key(target_isb);
  existing_id uuid;
  card jsonb;
  started uuid;
begin
  if actor_role is null or actor_role='Engineer' then
    raise exception 'Project progress staff access required' using errcode='42501';
  end if;
  if nullif(client_key,'') is null or nullif(btrim(client_name),'') is null or char_length(btrim(client_name))>200 then
    raise exception 'Enter a client name and select an imported client ID.' using errcode='23514';
  end if;
  if target_stage is null or target_stage not in ('Inquiry','Site Assessment','Proposal','Contract Signing','Installation','System Turnover','Net Metering')
    or (target_stage in ('Installation','System Turnover') and requested is null)
    or (target_stage='Net Metering' and requested is distinct from true)
    or (target_stage in ('Inquiry','Site Assessment','Proposal','Contract Signing') and requested is not null) then
    raise exception 'Choose a valid starting stage and net metering option.' using errcode='23514';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('imported_project:'||client_key,0));
  select c.id into existing_id from public.clients c
    where lower(c.isb)=lower(btrim(target_isb)) and public.can_read_client(c.id);
  if found then return existing_id; end if;

  select entry into card from jsonb_array_elements(public.client_directory()->'cards') entry
    where entry->>'id' is null and lower(entry->>'isb')=lower(btrim(target_isb));
  if card is null then raise exception 'This imported client is unavailable.'; end if;
  if exists(select 1 from public.clients c where public.field_isb_key(c.isb)=client_key) then
    raise exception 'A CRM project already exists under this client ID. Open it from Clients.';
  end if;

  insert into public.clients(isb,name,address,stage,net_metering_requested)
  values(card->>'isb',btrim(client_name),card->>'address',target_stage,requested)
  on conflict (lower(isb)) do nothing returning id into started;
  if started is null then
    select c.id into started from public.clients c where lower(c.isb)=lower(card->>'isb') and public.can_read_client(c.id);
    if started is null then raise exception 'A CRM project already exists under this client ID.'; end if;
    return started;
  end if;

  if requested then
    insert into public.net_metering_applications(client_id,phase) values(started,
      case target_stage when 'Installation' then 2 when 'System Turnover' then 3 else 4 end);
  end if;
  return started;
end $$;

revoke execute on function public.start_imported_project(text,text,public.lead_stage,boolean) from public,anon;
grant execute on function public.start_imported_project(text,text,public.lead_stage,boolean) to authenticated;
notify pgrst, 'reload schema';
