create type public.employee_team as enum ('Installation','Marketing','Technical','Admin');

alter table public.employees add column team public.employee_team;

create function public.approve_employee(target uuid,employee_email text,employee_name text,
  employee_role public.employee_role,actor uuid,employee_team public.employee_team) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform public.approve_employee(target,employee_email,employee_name,employee_role,actor);
  update public.employees set team=employee_team where id=target;
  return target;
end $$;

create function public.set_employee_team(target uuid,employee_team public.employee_team) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if public.employee_role_for_user() is distinct from 'Admin' then
    raise exception 'Administrator access required.' using errcode='42501';
  end if;
  update public.employees set team=employee_team where id=target;
  if not found then raise exception 'Employee account unavailable.'; end if;
  insert into public.activity(actor,entity,action,entity_id,changes)
    values(auth.uid(),'employees','team updated',target,jsonb_build_object('team',employee_team));
  return target;
end $$;

revoke execute on function public.approve_employee(uuid,text,text,public.employee_role,uuid,public.employee_team) from public,anon,authenticated;
grant execute on function public.approve_employee(uuid,text,text,public.employee_role,uuid,public.employee_team) to service_role;
revoke execute on function public.set_employee_team(uuid,public.employee_team) from public,anon,authenticated;
grant execute on function public.set_employee_team(uuid,public.employee_team) to authenticated;

notify pgrst, 'reload schema';
