import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';

test('field inventory omits descriptions and attaches files to their approved ISB or Teamup event',async t=>{
  const db=await PGlite.create();
  t.after(()=>db.close());
  const apply=async path=>db.exec(await readFile(path,'utf8'));
  await apply('demo/auth.sql');
  await apply('demo/field-storage.sql');
  for(const migration of (await readdir('supabase/migrations')).sort()){
    await apply('supabase/migrations/'+migration);
    if(migration.startsWith('202612080002')) await apply('demo/sample.sql');
  }
  await apply('demo/calendars.sql');
  const engineer='10000000-0000-4000-8000-000000000004';
  const office='10000000-0000-4000-8000-000000000003';
  const client='20000000-0000-4000-8000-000000000001';
  const linked='30000000-0000-4000-8000-000000000001';
  const imported='30000000-0000-4000-8000-000000000002';
  const denied='30000000-0000-4000-8000-000000000003';
  const crmFile='50000000-0000-4000-8000-000000000001';
  const eventFile='50000000-0000-4000-8000-000000000002';

  const as=(id,sql,args=[])=>db.transaction(async tx=>{
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[id]);
    await tx.exec('set local role authenticated');
    return (await tx.query(sql,args)).rows;
  });
  for (const [id,title,calendar] of [
    [linked,'ISB_1042_ELENA RAMOS','general'],
    [imported,'**EXP**BL**ISB_1030_ATTY ANDRE PALACIOS**NESS','general'],
    [denied,'ISB_1099_HIDDEN CLIENT','commercial'],
  ]) {
    await db.query(`insert into calendar_events(id,calendar_id,teamup_id,details)
      values($1,$2,$3,$4)`,[id,calendar,id,{
      title,start_dt:'2026-11-24',location:'10.739222, 122.539956',all_day:true,
      subcalendar_ids:[1],notes:'Private event description'
    }]);
  }
  await db.query("update calendar_connections set view_roles=array['Dispatch']::employee_role[],edit_roles=array['Dispatch']::employee_role[] where id='commercial'");
  const cards=(await as(engineer,'select field_client_directory() as cards'))[0].cards;
  assert.equal(cards.filter(value=>value.isb==='ISB-1042').length,1);
  assert.equal(cards.find(value=>value.isb==='ISB-1042').client_id,client);
  assert.ok(cards.some(value=>value.name==='Atty Andre Palacios'.toUpperCase() && value.all_day && value.starts==='2026-11-24'));
  assert.ok(cards.some(value=>value.client_id && !value.starts));
  assert.ok(!cards.some(value=>value.isb==='ISB_1099'));
  assert.ok(cards.every(value=>!('notes' in value) && !('contact' in value) && !('description' in value)));
  const prepare=(id,target,event,file)=>as(id,'select field_card_file_prepare($1,$2,$3,$4,$5) as result',
    [file,target,event,'sample.pdf',7]).then(([row])=>row.result);
  await assert.rejects(prepare(engineer,null,denied,eventFile),{code:'42501'});
  const store=(actor,file)=>as(actor,"insert into storage.objects(bucket_id,name,metadata) values('crm-files',$1,$2)",[file.key,{size:7}]);
  const first=await prepare(engineer,client,null,crmFile);
  await assert.rejects(store(office,first),{code:'42501'});
  await store(engineer,first);
  assert.equal((await prepare(engineer,client,null,crmFile)).uploaded,true);
  const complete=(id,file)=>as(id,'select field_card_file_complete($1)',[file]);
  await assert.rejects(complete(office,crmFile),{code:'42501'});
  await complete(engineer,crmFile);
  await complete(engineer,crmFile);
  const second=await prepare(engineer,null,imported,eventFile);
  await store(engineer,second);
  await complete(engineer,eventFile);
  const visible=await as(office,'select id,client_id,calendar_event_id from files where available and id=any($1::uuid[])',
    [[crmFile,eventFile]]);
  assert.equal(visible.find(file=>file.id===crmFile).client_id,client);
  assert.equal(visible.find(file=>file.id===eventFile).calendar_event_id,imported);
  await assert.rejects(db.query('update calendar_events set client_id=$1 where id=$2',[client,imported]),
    /ISB link is fixed/);
  const newClient=(await db.query("insert into clients(isb,name) values('ISB-1030','Atty Andre Palacios') returning id")).rows[0].id;
  await db.query('update calendar_events set client_id=$1 where id=$2',[newClient,imported]);
  const jobs=await db.query("select resource_id from integration_jobs where kind='archive' and resource_id=any($1::uuid[])",
    [[crmFile,eventFile]]);
  assert.equal(jobs.rows.length,2);
});
