alter table public.inquiries drop constraint inquiries_source_check;
alter table public.inquiries add constraint inquiries_source_check
  check (source in ('Messenger','Instagram','WhatsApp','Phone','Walk-in'));

create table public.meta_threads (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('facebook','instagram','whatsapp')),
  account_id text not null,
  contact_id text not null,
  contact_name text,
  client_id uuid references public.clients on delete set null,
  assignee uuid references public.employees on delete set null,
  last_message_at timestamptz not null,
  last_inbound_at timestamptz,
  read_at timestamptz,
  preview text not null default '',
  unique(channel,account_id,contact_id)
);
create index meta_threads_recent on public.meta_threads(last_message_at desc,id desc);
create table public.meta_messages (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references public.meta_threads on delete cascade,
  provider_id text not null,
  outgoing boolean not null,
  body text not null,
  has_attachment boolean not null,
  sent_at timestamptz not null,
  unique(thread_id,provider_id)
);
create index meta_messages_recent on public.meta_messages(thread_id,sent_at desc,id desc);
create table public.meta_reply_attempts (
  id uuid primary key,
  thread_id uuid not null references public.meta_threads on delete cascade,
  employee_id uuid not null references public.employees,
  body text not null,
  status text not null default 'sending' check (status in ('sending','sent','failed','unconfirmed'))
);
alter table public.meta_threads enable row level security;
alter table public.meta_messages enable row level security;
alter table public.meta_reply_attempts enable row level security;
revoke all on public.meta_threads,public.meta_messages,public.meta_reply_attempts from public,anon,authenticated;

create function public.can_manage_meta_conversations() returns boolean
language sql stable security definer set search_path=pg_catalog,public as $$
  select public.employee_role_for_user() is not null and exists (
    select 1 from public.employees where id=auth.uid() and (role='Admin' or team='Marketing')
  )
$$;

create function public.meta_ingest(deliveries jsonb) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare item jsonb; target uuid; stamp timestamptz; incoming boolean; snippet text;
begin
  -- Use a consistent order when locking several threads from one webhook.
  for item in select value from jsonb_array_elements(deliveries)
    order by value->>'channel',value->>'account_id',value->>'contact_id',value->>'sent_at'
  loop
    stamp := (item->>'sent_at')::timestamptz;
    incoming := not (item->>'outgoing')::boolean;
    snippet := left(coalesce(nullif(item->>'body',''),'Attachment'),160);
    insert into public.meta_threads(channel,account_id,contact_id,contact_name,last_message_at,preview)
      values(item->>'channel',item->>'account_id',item->>'contact_id',item->>'contact_name',stamp,snippet)
      on conflict(channel,account_id,contact_id) do update set
        contact_name=coalesce(excluded.contact_name,meta_threads.contact_name)
      returning id into target;
    insert into public.meta_messages(thread_id,provider_id,outgoing,body,has_attachment,sent_at)
      values(target,item->>'provider_id',not incoming,item->>'body',(item->>'has_attachment')::boolean,stamp)
      on conflict(thread_id,provider_id) do nothing;
    if found then
      update public.meta_threads set
        preview=case when stamp>=last_message_at then snippet else preview end,
        last_message_at=greatest(last_message_at,stamp),
        last_inbound_at=case when incoming then greatest(last_inbound_at,stamp) else last_inbound_at end
      where id=target;
    end if;
  end loop;
end $$;

create function public.meta_conversations(target uuid, start_at integer, channel_filter text, search_text text) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog,public as $$
declare result jsonb;
begin
  if not public.can_manage_meta_conversations() then raise exception 'Conversation access required.' using errcode='42501'; end if;
  if start_at<0 or start_at>100000 then raise exception 'Invalid page.'; end if;
  if target is null then
    select coalesce(jsonb_agg(to_jsonb(t) order by t.last_message_at desc,t.id desc),'[]') into result
    from (
      select t.id,t.channel,t.account_id,t.contact_id,t.contact_name,c.id as client_id,c.name as client_name,
        t.assignee,t.last_message_at,t.last_inbound_at,t.preview,
        coalesce(t.last_inbound_at>coalesce(t.read_at,'-infinity'),false) as unread
      from public.meta_threads t left join public.clients c on c.id=t.client_id and public.can_read_client(c.id)
      where (channel_filter is null or t.channel=channel_filter) and (
        search_text='' or position(lower(search_text) in lower(concat_ws(' ',t.contact_name,c.name,c.isb,t.contact_id,t.preview)))>0)
      order by t.last_message_at desc,t.id desc limit 31 offset start_at
    ) t;
  else
    select coalesce(jsonb_agg(to_jsonb(m) order by m.sent_at desc,m.id desc),'[]') into result
    from (
      select id,outgoing,body,has_attachment,sent_at from public.meta_messages where thread_id=target
      order by sent_at desc,id desc limit 31 offset start_at
    ) m;
  end if;
  return result;
end $$;

create function public.meta_update_thread(target uuid, op text, selection uuid, seen_at timestamptz) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if not public.can_manage_meta_conversations() then raise exception 'Conversation access required.' using errcode='42501'; end if;
  if op='read' and seen_at is not null then
    update public.meta_threads set read_at=greatest(read_at,least(seen_at,last_inbound_at)) where id=target;
  elsif op='assign' then
    if selection is not null and not exists (
      select 1 from public.employees where id=selection and active and (role='Admin' or team='Marketing')
    ) then raise exception 'Choose an active Marketing or Admin employee.'; end if;
    update public.meta_threads set assignee=selection where id=target;
  elsif op='link' then
    if selection is not null and not public.can_read_client(selection) then
      raise exception 'Client access required.' using errcode='42501';
    end if;
    update public.meta_threads set client_id=selection where id=target;
  else
    raise exception 'Unknown conversation action.';
  end if;
  if not found then raise exception 'Conversation unavailable.'; end if;
end $$;

create function public.meta_reserve_reply(target uuid, request_id uuid, reply_text text) returns jsonb
language plpgsql security definer set search_path=pg_catalog,public as $$
declare thread public.meta_threads; attempt public.meta_reply_attempts;
begin
  if not public.can_manage_meta_conversations() then raise exception 'Conversation access required.' using errcode='42501'; end if;
  select * into thread from public.meta_threads where id=target;
  if not found then raise exception 'Conversation unavailable.'; end if;
  if length(btrim(reply_text)) not between 1 and 1000 then raise exception 'Enter a reply up to 1,000 characters.'; end if;
  if thread.last_inbound_at is null or thread.last_inbound_at<=now()-interval '24 hours' then
    raise exception 'The standard reply window has closed. Open the channel to check available reply options.';
  end if;
  insert into public.meta_reply_attempts(id,thread_id,employee_id,body)
    values(request_id,target,auth.uid(),reply_text) on conflict(id) do nothing returning * into attempt;
  if found then
    return jsonb_build_object('status','ready','channel',thread.channel,'account_id',thread.account_id,'contact_id',thread.contact_id);
  end if;
  select * into attempt from public.meta_reply_attempts where id=request_id;
  if attempt.thread_id<>target or attempt.employee_id<>auth.uid() or attempt.body<>reply_text then
    raise exception 'This reply request was already used.';
  end if;
  return jsonb_build_object('status',attempt.status);
end $$;

create function public.meta_finish_reply(request_id uuid, outcome text, message_id text) returns void
language plpgsql security definer set search_path=pg_catalog,public as $$
declare attempt public.meta_reply_attempts; thread public.meta_threads;
begin
  update public.meta_reply_attempts set status=outcome
    where id=request_id and status='sending' returning * into attempt;
  if found and outcome='sent' then
    select * into thread from public.meta_threads where id=attempt.thread_id;
    perform public.meta_ingest(jsonb_build_array(jsonb_build_object(
      'channel',thread.channel,'account_id',thread.account_id,'contact_id',thread.contact_id,
      'provider_id',message_id,'outgoing',true,'body',attempt.body,'has_attachment',false,'sent_at',now()
    )));
  end if;
end $$;

revoke execute on function public.can_manage_meta_conversations(),public.meta_conversations(uuid,integer,text,text),
  public.meta_update_thread(uuid,text,uuid,timestamptz),public.meta_reserve_reply(uuid,uuid,text),
  public.meta_ingest(jsonb),public.meta_finish_reply(uuid,text,text) from public,anon,authenticated;
grant execute on function public.meta_conversations(uuid,integer,text,text),public.meta_update_thread(uuid,text,uuid,timestamptz),
  public.meta_reserve_reply(uuid,uuid,text) to authenticated;
grant execute on function public.meta_ingest(jsonb),public.meta_finish_reply(uuid,text,text) to service_role;
notify pgrst, 'reload schema';
