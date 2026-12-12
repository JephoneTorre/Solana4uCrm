create function public.set_client_stage(target uuid,stage public.lead_stage) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  employee_role public.employee_role := public.employee_role_for_user();
  changed uuid;
begin
  if employee_role is null or employee_role='Engineer' then raise exception 'Pipeline access required' using errcode='42501'; end if;
  update public.clients set stage=set_client_stage.stage where id=target returning id into changed;
  if changed is null then raise exception 'Client unavailable'; end if;
  return changed;
end $$;
revoke execute on function public.set_client_stage(uuid,public.lead_stage) from public,anon;
grant execute on function public.set_client_stage(uuid,public.lead_stage) to authenticated;
