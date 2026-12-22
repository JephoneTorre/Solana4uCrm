create function public.seed_demo_meta_conversations() returns void
language sql set search_path=pg_catalog,public as $$
  select public.meta_ingest(jsonb_agg(jsonb_build_object(
    'channel',channel,'account_id',account_id,'contact_id',contact_id,'contact_name',contact_name,
    'provider_id',provider_id,'outgoing',false,'body',body,'has_attachment',false,'sent_at',now()-delay
  )))
  from (values
    ('facebook','101','201','Elena Ramos','sample-facebook','Can we schedule a site assessment this week?',interval '12 minutes'),
    ('instagram','102','202','Ria Villanueva','sample-instagram','How much roof space would a 5 kW system need?',interval '28 minutes'),
    ('whatsapp','103','203','Marco Santos','sample-whatsapp','Can you send me a copy of the quotation?',interval '55 minutes')
  ) as sample(channel,account_id,contact_id,contact_name,provider_id,body,delay)
$$;
revoke execute on function public.seed_demo_meta_conversations() from public,anon,authenticated;
select public.seed_demo_meta_conversations();
