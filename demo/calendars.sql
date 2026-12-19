create table public.demo_calendar_teamup (
  calendar_id text not null, event_id text not null default gen_random_uuid()::text,
  data jsonb not null,version integer not null default 1,deleted boolean not null default false,
  changed_at timestamptz not null default now(),primary key(calendar_id,event_id)
);
create function public.seed_demo_calendars() returns void language sql as $$
  update public.calendar_connections set provider_id='mock'||id,enabled=true,writes_enabled=true,
    subcalendars=case id when 'residential' then array[1,2,3] when 'commercial' then array[1,2,4] else array[1,2] end,
    view_roles=array['Dispatch','Sales/Intake','Engineer']::public.employee_role[],
    edit_roles=array['Dispatch','Sales/Intake']::public.employee_role[],past_days=7,future_days=14;
  insert into public.demo_calendar_teamup(calendar_id,event_id,data)
  select id,'sample-1',jsonb_build_object('title',case when id='general' then 'Office planning' else name||' sample event' end,
    'start_dt',((now() at time zone 'Asia/Manila')::date+1)||'T09:00:00+08:00',
    'end_dt',((now() at time zone 'Asia/Manila')::date+1)||'T10:00:00+08:00',
    'location','Iloilo City','who','Nico Dela Cruz','notes','Sample event','all_day',false,'subcalendar_ids',jsonb_build_array(1))
  from public.calendar_connections;
$$;
select public.seed_demo_calendars();
