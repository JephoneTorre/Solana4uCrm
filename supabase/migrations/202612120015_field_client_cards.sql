create function public.field_client_card(target_visit uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare card jsonb;
begin
  if public.employee_role_for_user() is distinct from 'Engineer' then
    raise exception 'An approved engineer account is required' using errcode='42501';
  end if;

  select jsonb_build_object(
    'name',c.name,'isb',c.isb,'contact',c.contact,'address',c.address,
    'stage',c.stage,'interest',c.interest,'owner',owner.name,'next_action',c.next_action
  ) into card
  from public.visits v
  join public.clients c on c.id=v.client_id
  left join public.employees owner on owner.id=c.owner
  where v.id=target_visit and v.status='Scheduled' and v.engineer=auth.uid();

  if card is null then
    raise exception 'A scheduled visit assignment is required' using errcode='42501';
  end if;
  return card;
end $$;

revoke execute on function public.field_client_card(uuid) from public,anon,authenticated;
grant execute on function public.field_client_card(uuid) to authenticated;
