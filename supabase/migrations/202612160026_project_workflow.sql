alter table public.clients add column net_metering_requested boolean;
alter table public.net_metering_applications
  add column utility_activated_at timestamptz,
  add column final_turnover_at timestamptz;

update public.clients c set net_metering_requested=true,
  stage=(case when a.status='Done' then 'Project Complete' when a.phase=4 then 'Net Metering'
    when a.phase=3 then 'System Turnover' when a.phase=2 then 'Installation' else 'Contract Signing' end)::public.lead_stage
from public.net_metering_applications a where a.client_id=c.id;

create or replace function public.set_client_stage(target uuid,stage public.lead_stage) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare c public.clients;
begin
  if public.employee_role_for_user() is null or public.employee_role_for_user()='Engineer' then
    raise exception 'Pipeline access required' using errcode='42501';
  end if;
  select * into c from public.clients where id=target for update;
  if not found then raise exception 'Client unavailable'; end if;
  if c.stage=stage then return target; end if;
  if stage in ('Contract Signing','Installation','System Turnover','Net Metering','Project Complete')
    or c.stage in ('Contract Signing','Installation','System Turnover','Net Metering','Project Complete') then
    raise exception 'Advance this client from Project progress.';
  end if;
  update public.clients set stage=set_client_stage.stage where id=target;
  return target;
end $$;

alter function public.crm_write(text,jsonb) rename to crm_write_before_project_workflow;
revoke execute on function public.crm_write_before_project_workflow(text,jsonb) from authenticated;
create function public.crm_write(op text,p jsonb) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare current_stage public.lead_stage;
begin
  if op='client' then
    select stage into current_stage from public.clients where id=(p->>'id')::uuid for update;
    if not found then raise exception 'Client unavailable'; end if;
    p := p||jsonb_build_object('stage',current_stage);
  end if;
  return public.crm_write_before_project_workflow(op,p);
end $$;
revoke execute on function public.crm_write(text,jsonb) from public,anon;
grant execute on function public.crm_write(text,jsonb) to authenticated;

create function public.project_workflow(op text,input jsonb) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  target uuid := (input->>'client_id')::uuid;
  role public.employee_role := public.employee_role_for_user();
  c public.clients;
  a public.net_metering_applications;
  next_stage public.lead_stage;
  next_phase integer;
  requested boolean := (input->>'requested')::boolean;
begin
  if role is null or target is null or not public.can_read_client(target) then
    raise exception 'Client access required' using errcode='42501';
  end if;
  select * into c from public.clients where id=target for update;
  if not found then raise exception 'Client unavailable'; end if;

  if op='choice' then
    if role='Engineer' then raise exception 'Contract signing access required' using errcode='42501'; end if;
    if c.stage not in ('Contract Signing','Closed Won') or requested is null then
      raise exception 'Record the net metering choice at contract signing.';
    end if;
    if not requested then
      select * into a from public.net_metering_applications where client_id=target for update;
      if found then
        if a.phase<>1 or a.status<>'To prepare' or exists(select 1 from public.net_metering_requirements where client_id=target)
          or exists(select 1 from public.net_metering_reminders where client_id=target) then
          raise exception 'This application already has activity. Keep it on the net metering path.';
        end if;
        delete from public.net_metering_applications where client_id=target;
      end if;
    end if;
    if requested then insert into public.net_metering_applications(client_id) values(target) on conflict do nothing; end if;
    update public.clients set net_metering_requested=requested,stage='Contract Signing' where id=target;
    return target;
  end if;

  if op is null or op not in ('advance','close_lost') then raise exception 'Unknown project action.'; end if;
  if c.stage is distinct from (input->>'expected_stage')::public.lead_stage then
    raise exception 'The project stage has changed. Refresh and try again.';
  end if;
  if role='Engineer' and (op<>'advance' or c.stage not in ('Installation','System Turnover')) then
    raise exception 'Project stage access required' using errcode='42501';
  end if;
  if op='close_lost' then
    if c.net_metering_requested is not null or c.stage not in ('Inquiry','Site Assessment','Proposal','Follow-up','Follow-up Visit','Closed Won','Contract Signing') then
      raise exception 'This project can no longer be closed as a lost inquiry.';
    end if;
    next_stage := 'Closed Lost';
  else
    case c.stage
      when 'Inquiry' then next_stage := 'Site Assessment';
      when 'Site Assessment' then next_stage := 'Proposal';
      when 'Proposal','Follow-up','Follow-up Visit' then next_stage := 'Contract Signing';
      when 'Contract Signing','Closed Won' then
        if c.net_metering_requested is null then raise exception 'Choose whether the client wants net metering first.'; end if;
        next_stage := 'Installation'; next_phase := 2;
      when 'Installation' then next_stage := 'System Turnover'; next_phase := 3;
      when 'System Turnover' then
        if c.net_metering_requested then next_stage := 'Net Metering'; next_phase := 4;
        else next_stage := 'Project Complete'; end if;
      else raise exception 'This project has no further project handoff.';
    end case;
  end if;
  if next_phase is not null and c.net_metering_requested then
    select * into a from public.net_metering_applications where client_id=target for update;
    if not found or a.phase<>next_phase-1 then raise exception 'The net metering handoff has changed. Refresh and try again.'; end if;
    update public.net_metering_applications set phase=next_phase where client_id=target;
  end if;
  update public.clients set stage=next_stage where id=target;
  if nullif(btrim(input->>'note'),'') is not null then
    if char_length(input->>'note')>500 then raise exception 'Stage notes have a 500 character limit' using errcode='23514'; end if;
    update public.activity set changes=changes||jsonb_build_object('stage_note',jsonb_build_object('to',btrim(input->>'note')))
    where id=(select max(id) from public.activity where client_id=target and entity='clients' and changes ? 'stage');
  end if;
  return target;
end $$;

alter function public.net_metering_write(text,jsonb) rename to net_metering_write_before_project_workflow;
revoke execute on function public.net_metering_write_before_project_workflow(text,jsonb) from authenticated;
create function public.net_metering_write(op text,input jsonb) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  target uuid := (input->>'client_id')::uuid;
  c public.clients;
  a public.net_metering_applications;
  role public.employee_role := public.employee_role_for_user();
begin
  if role is null or target is null or not public.can_read_client(target) then
    raise exception 'Client access required' using errcode='42501';
  end if;
  if op in ('create','advance') then raise exception 'Open or advance this application from Project progress.'; end if;
  if op='move' and input->>'status'='Done' then raise exception 'Record final net metering turnover to mark this application Done.'; end if;
  if op in ('move','utility_activated','final_turnover') then
    select * into c from public.clients where id=target for update;
    select * into a from public.net_metering_applications where client_id=target for update;
    if not found then raise exception 'Net metering application unavailable.'; end if;
    if op='final_turnover' and a.final_turnover_at is not null then return target; end if;
    if a.status='Done' then raise exception 'Final turnover is already recorded.'; end if;
    if op='utility_activated' or op='final_turnover' or (op='move' and input->>'status' in ('Ongoing · OBO','Ongoing · Utility')) then
      if c.stage<>'Net Metering' or a.phase<>4 then raise exception 'Complete system turnover and hand the project to the Net Metering Department first.'; end if;
    end if;
    if op='utility_activated' then
      if role='Engineer' then raise exception 'Net metering department access required' using errcode='42501'; end if;
      update public.net_metering_applications set utility_activated_at=coalesce(utility_activated_at,now()) where client_id=target;
      return target;
    end if;
    if op='final_turnover' then
      if role='Engineer' then raise exception 'Net metering department access required' using errcode='42501'; end if;
      if a.utility_activated_at is null then raise exception 'Record utility activation before final turnover.'; end if;
      if input->'notified' is distinct from 'true'::jsonb or input->'documents_handed_over' is distinct from 'true'::jsonb
        or input->'credits_explained' is distinct from 'true'::jsonb then raise exception 'Confirm all three final turnover steps.'; end if;
      update public.net_metering_applications set status='Done',pending_reason='',final_turnover_at=now() where client_id=target;
      update public.clients set stage='Project Complete' where id=target;
      return target;
    end if;
  end if;
  return public.net_metering_write_before_project_workflow(op,input);
end $$;
revoke execute on function public.project_workflow(text,jsonb),public.net_metering_write(text,jsonb) from public,anon;
grant execute on function public.project_workflow(text,jsonb),public.net_metering_write(text,jsonb) to authenticated;
