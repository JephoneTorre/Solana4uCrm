import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';

const sales='10000000-0000-4000-8000-000000000002';
const engineer='10000000-0000-4000-8000-000000000004';
const elena='20000000-0000-4000-8000-000000000001';

test('the directory and milestone RPCs match exact ISBs across authorized calendars',async t=>{
  const db=await PGlite.create();
  t.after(()=>db.close());
  for (const file of [
    'demo/auth.sql','supabase/migrations/202612080001_crm.sql','supabase/migrations/202612080002_operations.sql',
    'demo/sample.sql','supabase/migrations/202612080004_inquiry_attachments.sql',
    'supabase/migrations/202612080005_client_stage.sql','supabase/migrations/202612080006_teamup_visits.sql',
    'supabase/migrations/202612080007_calendar_mirror.sql','supabase/migrations/202612090008_calendar_sync_recovery.sql',
    'supabase/migrations/202612090009_calendar_change_polling.sql','supabase/migrations/202612090010_calendar_event_popup.sql',
    'supabase/migrations/202612100011_client_directory.sql','supabase/migrations/202612100012_client_inventory.sql',
    'supabase/migrations/202612100013_calendar_permission_refresh.sql','demo/calendars.sql'
  ]) await db.exec(await readFile(file,'utf8'));

  async function as(employee,sql,args=[]) {
    return db.transaction(async tx=>{
      await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[employee]);
      await tx.exec('set local role authenticated');
      return (await tx.query(sql,args)).rows[0]?.value;
    });
  }
  const directory=(employee=sales)=>as(employee,'select public.client_directory() as value');
  const progress=(isb,employee=sales)=>as(employee,'select public.client_progress($1) as value',[isb]);
  const remote=(connection,id,title,start,version='1',custom)=>
    db.query('select public.merge_calendar_event($1,$2)',[connection,{
      id,version,cancelled:false,recurring:false,details:{title,start_dt:start,end_dt:start.slice(0,10)+'T18:00:00Z',
        all_day:false,location:'Pavia, Iloilo',who:'Nico Dela Cruz',subcalendar_ids:[1],directory_isb:custom}
    }]);

  await db.exec("insert into public.clients(isb,name,address) values ('ISB-01042','Elena Ramos','Dumangas, Iloilo')");
  await remote('general','assessment','isb-1042 · Site Assessment','2025-12-08T08:00:00Z');
  await remote('residential','return','ISB-1042 · Follow-up Visit','2030-12-09T08:00:00Z');
  await remote('services','custom','Visit for ISB-01042','2030-12-10T08:00:00Z','1','ISB-00042');
  await remote('services','ambiguous','ISB-9995 or ISB-9996','2030-12-11T08:00:00Z');
  await remote('services','meeting','Office planning, room 1234','2030-12-12T08:00:00Z');
  await remote('technical','restricted','ISB-02000 · Technical visit','2030-12-13T08:00:00Z');
  await db.exec("update public.calendar_connections set view_roles=edit_roles where id='technical'");

  let result=await directory();
  assert.equal(result.calendars.length,6);
  const sameName=result.cards.filter(card=>card.name==='Elena Ramos');
  assert.deepEqual(sameName.map(card=>card.isb),['ISB-01042','ISB-1042']);
  const card=()=>result.cards.find(item=>item.isb==='ISB-1042');
  assert.deepEqual(card().visits.map(visit=>visit.calendar_id),['general','residential']);
  assert.equal(card().stage,'Inquiry');
  const imported=result.cards.find(item=>item.isb==='ISB-00042');
  assert.equal(imported.stage,null);
  assert.equal(imported.id,null);
  assert.equal(imported.address,'Pavia, Iloilo');
  assert.equal(sameName[0].visits.length,0);
  assert.ok(!result.cards.some(item=>/999[56]|1234/.test(item.isb)));

  const originally=card().visits[1];
  await remote('residential','return','ISB-1042 · Follow-up Visit','2030-12-16T09:00:00Z','2');
  result=await directory();
  assert.equal(card().stage,'Inquiry');
  assert.deepEqual(card().visits[1],{...originally,start:'2030-12-16T09:00:00Z'});
  assert.ok((await progress('isb-1042')).some(entry=>entry.label==='Visit rescheduled' && entry.visit_start==='2030-12-16T09:00:00Z'));

  const viewer=await directory(engineer);
  assert.ok(!viewer.calendars.some(calendar=>calendar.id==='technical'));
  assert.ok(!viewer.cards.some(item=>['ISB-1042','ISB-02000','ISB-01042'].includes(item.isb)));
  assert.ok(viewer.cards.some(item=>item.isb==='ISB-00042'));
  assert.deepEqual(await progress('ISB-1042',engineer),[]);
  await assert.rejects(as(engineer,"select public.set_client_progress($1,'Proposal','No access') as value",[elena]),{code:'42501'});
  await as(sales,"select public.set_client_progress($1,'Proposal','Assessment signed off') as value",[elena]);
  assert.ok((await progress('ISB-1042')).some(entry=>entry.stage==='Proposal' && entry.note==='Assessment signed off' && entry.employee));

  // A repeat scan can populate a newly configured field without a provider version change.
  await remote('services','custom','Visit for ISB-01042','2030-12-10T08:00:00Z','1','ISB-00043');
  result=await directory();
  assert.ok(!result.cards.some(item=>item.isb==='ISB-00042'));
  assert.ok(result.cards.some(item=>item.isb==='ISB-00043'));
  await db.query("select public.merge_calendar_event('services',$1)",[{id:'custom',cancelled:true}]);
  const cancelled=(await directory()).cards.find(item=>item.isb==='ISB-00043');
  assert.equal(cancelled.stage,null);
  assert.equal(cancelled.visits[0].cancelled,true);

  // The live Teamup inventory has explicit title tags and may precede CRM intake setup.
  await db.exec('delete from public.crm_settings');
  await remote('commercial','tagged','**SITE**ISB_0042_Maria de la Cruz_Initial visit','2030-12-17T08:00:00Z');
  await remote('general','tagged-return','**RETURN**isb_0042_Maria de la Cruz','2030-12-18T08:00:00Z');
  await remote('commercial','another-tag','ISB_042_Maria de la Cruz','2030-12-17T08:00:00Z');
  await remote('commercial','two-tags','ISB_808_First client_ISB_809_Second client','2030-12-17T08:00:00Z');
  const inventory=(await directory()).cards;
  const maria=inventory.filter(item=>item.name==='Maria de la Cruz');
  assert.deepEqual(maria.map(item=>item.isb),['isb_0042','ISB_042']);
  assert.equal(maria[0].visits.length,2);
  assert.ok(!inventory.some(item=>['ISB_808','ISB_809'].includes(item.isb)));

  // Changing link permissions reveals full details without changing the Teamup event version.
  await remote('technical','restricted-visit','Reserved','2030-12-19T08:00:00Z');
  const before=(await db.query("select id,revision from public.calendar_events where teamup_id='restricted-visit'")).rows[0];
  await remote('technical','restricted-visit','ISB_0023_Example Client','2030-12-19T08:00:00Z');
  const revealed=(await directory()).cards.find(item=>item.isb==='ISB_0023');
  assert.equal(revealed.name,'Example Client');
  assert.equal(revealed.visits[0].id,before.id);
  assert.ok(!(await directory(engineer)).cards.some(item=>item.isb==='ISB_0023'));
  const after=(await db.query("select revision from public.calendar_events where id=$1",[before.id])).rows[0];
  assert.notEqual(after.revision,before.revision);
  await remote('technical','restricted-visit','ISB_0023_Example Client','2030-12-19T08:00:00Z');
  const unchanged=(await db.query("select revision from public.calendar_events where id=$1",[before.id])).rows[0];
  assert.equal(unchanged.revision,after.revision);
});
