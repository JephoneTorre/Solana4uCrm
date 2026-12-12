insert into public.crm_settings(isb_pattern,teamup_calendars) values('ISB-[0-9]+',array[1,2]);
insert into auth.users(id,email) values
 ('10000000-0000-4000-8000-000000000001','admin@example.test'),
 ('10000000-0000-4000-8000-000000000002','intake@example.test'),
 ('10000000-0000-4000-8000-000000000003','dispatch@example.test'),
 ('10000000-0000-4000-8000-000000000004','engineer@example.test');
insert into employees(id,email,name,role) values
 ('10000000-0000-4000-8000-000000000001','admin@example.test','Mara Reyes','Admin'),
 ('10000000-0000-4000-8000-000000000002','intake@example.test','Paolo Santos','Sales/Intake'),
 ('10000000-0000-4000-8000-000000000003','dispatch@example.test','Lea Villanueva','Dispatch'),
 ('10000000-0000-4000-8000-000000000004','engineer@example.test','Nico Dela Cruz','Engineer');
insert into clients(id,isb,name,contact,address,interest,stage,owner,next_action,archive_folder,created_at) values
 ('20000000-0000-4000-8000-000000000001','ISB-1042','Elena Ramos','0917 000 1042','Pavia, Iloilo','5 kW hybrid solar','Inquiry','10000000-0000-4000-8000-000000000002','Collect a recent electric bill','ISB-1042 Elena Ramos',now()),
 ('20000000-0000-4000-8000-000000000002','ISB-1039','Guevarra Residence','0917 000 1039','Oton, Iloilo','6 kW grid-tied','Site Assessment','10000000-0000-4000-8000-000000000003','Measure available roof area','ISB-1039 Guevarra Residence',now()-interval '1 day'),
 ('20000000-0000-4000-8000-000000000003','ISB-1036','Bayview Café','0917 000 1036','Jordan, Guimaras','10 kW commercial solar','Proposal','10000000-0000-4000-8000-000000000002','Send revised battery option','ISB-1036 Bayview Cafe',now()-interval '2 days'),
 ('20000000-0000-4000-8000-000000000004','ISB-1035','Amihan Family Farm','','San Miguel, Iloilo','Solar pump','Follow-up','10000000-0000-4000-8000-000000000002','Call about financing',null,now()-interval '3 days'),
 ('20000000-0000-4000-8000-000000000005','ISB-1028','Mateo Lim','','Buenavista, Guimaras','4 kW rooftop','Follow-up Visit','10000000-0000-4000-8000-000000000003','Confirm meter location',null,now()-interval '4 days'),
 ('20000000-0000-4000-8000-000000000006','ISB-1021','Cecilia Tan','','Jaro, Iloilo City','8 kW grid-tied','Closed Won','10000000-0000-4000-8000-000000000002','Handoff to installation',null,now()-interval '5 days');
insert into tasks(client_id,title,assignee,due_date) values
 ('20000000-0000-4000-8000-000000000001','Request an electric bill','10000000-0000-4000-8000-000000000002',current_date-1),
 ('20000000-0000-4000-8000-000000000003','Follow up on proposal','10000000-0000-4000-8000-000000000002',current_date-2);
insert into visits(client_id,kind,engineer,calendar_ids,starts_at,ends_at,address,sync_status) values
 ('20000000-0000-4000-8000-000000000002','Site Assessment','10000000-0000-4000-8000-000000000004',array[1],
  ((now() at time zone 'Asia/Manila')::date+time '14:00') at time zone 'Asia/Manila',((now() at time zone 'Asia/Manila')::date+time '15:00') at time zone 'Asia/Manila','Oton, Iloilo','Synced'),
 ('20000000-0000-4000-8000-000000000005','Follow-up Visit','10000000-0000-4000-8000-000000000004',array[1],
  (((now() at time zone 'Asia/Manila')::date+1)+time '13:30') at time zone 'Asia/Manila',(((now() at time zone 'Asia/Manila')::date+1)+time '14:30') at time zone 'Asia/Manila','Buenavista, Guimaras','Synced');
insert into proposals(client_id,title,amount,status,notes)
values('20000000-0000-4000-8000-000000000003','10 kW commercial system',435000,'Draft','Battery option to be quoted separately.');
create table public.demo_teamup (id text primary key default gen_random_uuid()::text, remote_id text unique not null, event jsonb not null, version integer not null default 1);
