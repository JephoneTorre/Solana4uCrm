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
  const saveInquiry=async input=>(await as(office,"select crm_write('inquiry',$1) as result",[input]))[0].result;
  for (const [id,title,calendar] of [
    [linked,'ISB_1042_ELENA RAMOS','general'],
    [imported,'**EXP**BL**ISB_1030_ATTY ANDRE PALACIOS**NESS','general'],
    [denied,'ISB_1099_HIDDEN CLIENT','commercial'],
    ['30000000-0000-4000-8000-000000000005','ISB_1068_DUPLICATE TEST CLIENT','general'],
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
  const importedInquiry={approved:true,source:'Phone',raw_text:'',create_client:true,
    draft:{name:'Duplicate Test Client',contact:'',address:'Iloilo City',interest:''}};
  await assert.rejects(saveInquiry({...importedInquiry,isb:''}),/A client with this name already exists \(ISB_1068\)/);
  await assert.rejects(saveInquiry({...importedInquiry,isb:'ISB-1068'}),/A client with this name and ID already exists \(ISB_1068\)/);

  await t.test('staff can start editable progress for an imported client without losing its Teamup visit',async()=>{
    const start=(actor,isb,stage,requested)=>as(actor,'select start_imported_project($1,$2,$3,$4) as id',
      [isb,'Duplicate Test Client',stage,requested]).then(([row])=>row.id);
    await assert.rejects(start(engineer,'ISB_1068','Net Metering',true),{code:'42501'});
    await assert.rejects(start('10000000-0000-4000-8000-000000000002','ISB_1099','Inquiry',null),/imported client is unavailable/);
    await assert.rejects(start(office,'ISB_1068','System Turnover',null),{code:'23514'});
    const id=await start(office,'ISB_1068','Net Metering',true);
    assert.equal(await start(office,'ISB_1068','Inquiry',null),id);
    const [client]=(await db.query('select isb,stage,address,net_metering_requested from clients where id=$1',[id])).rows;
    assert.deepEqual(client,{isb:'ISB_1068',stage:'Net Metering',address:'10.739222, 122.539956',net_metering_requested:true});
    const [application]=(await db.query('select phase,status from net_metering_applications where client_id=$1',[id])).rows;
    assert.deepEqual(application,{phase:4,status:'To prepare'});
    const [{directory}]=await as(office,'select client_directory() as directory');
    const [card]=directory.cards.filter(card=>card.isb==='ISB_1068');
    assert.equal(card.id,id);
    assert.equal(card.visits[0].id,'30000000-0000-4000-8000-000000000005');
  });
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

  await t.test('ASB intake, Teamup imports, and Drive use the same client ID',async()=>{
    const event='30000000-0000-4000-8000-000000000004';
    await db.query(`insert into calendar_events(id,calendar_id,teamup_id,details) values($1::uuid,'general',$1::uuid::text,$2)`,[event,{
      title:'**SITE**ASB_1042_ASB Client**DONE',start_dt:'2026-11-24',location:'Iloilo City',all_day:true,subcalendar_ids:[1],
    }]);
    const directory=async()=>(await as(office,'select client_directory() as result'))[0].result.cards;
    const before=(await directory()).find(row=>row.isb==='ASB-1042');
    assert.equal(before.id,null);
    assert.equal(before.name,'ASB Client');
    assert.equal(before.visits[0].id,event);

    const inquiry={approved:true,source:'Phone',raw_text:'',isb:'asb_1042',create_client:true,
      draft:{name:'ASB Client',contact:'',address:'Iloilo City',interest:''}};
    await assert.rejects(saveInquiry(inquiry),/A client with this name and ID already exists \(ASB-1042\)/);
    inquiry.draft.name='ASB Site Contact';
    const created=await saveInquiry(inquiry);
    const clientRows=await db.query('select id,isb from clients where id=(select client_id from inquiries where id=$1)',[created]);
    const [asbClient]=clientRows.rows;
    assert.equal(asbClient.isb,'ASB-1042');
    const followUp={...inquiry,isb:'ASB-1042',matched_client:asbClient.id,create_client:false};
    await assert.rejects(saveInquiry(followUp),/A client with this name and ID already exists/);
    await saveInquiry({...followUp,draft:{...inquiry.draft,name:'Another contact'}});
    const after=await directory();
    assert.deepEqual(after.filter(row=>row.isb==='ASB-1042').map(row=>row.id),[asbClient.id]);
    assert.equal(after.find(row=>row.id===asbClient.id).visits[0].id,event);
    assert.equal(after.find(row=>row.isb==='ISB-1042').id,client);
    const mobile=(await as(engineer,'select field_client_directory() as cards'))[0].cards;
    assert.deepEqual(mobile.filter(row=>row.isb==='ASB-1042').map(row=>row.client_id),[asbClient.id]);
    const drive=(await db.query('select state from client_drive_jobs where client_id=$1 and file_id is null',[asbClient.id])).rows;
    assert.deepEqual(drive,[{state:'Pending'}]);
  });

  await t.test('Teamup follow-up advances early CRM stages and respects manual moves back',async()=>{
    const addEvent=(id,title,sub,cancelled=false,calendar='residential')=>{
      const details={title,start_dt:'2026-11-24',all_day:true,subcalendar_ids:[sub]};
      return db.query(`insert into calendar_events(calendar_id,teamup_id,details,baseline,cancelled)
        values($1,$2,$3,$3,$4)`,[calendar,id,details,cancelled]);
    };
    const sync=()=>db.query("select sync_teamup_follow_up('residential',array[3])");
    const milestones=async isb=>(await as(office,'select client_progress($1) as milestones',[isb]))[0].milestones;
    await addEvent('follow-up-client','ISB_1042_ELENA RAMOS',3);
    await addEvent('follow-up-import','ISB_1088_TEST IMPORT',3);
    await addEvent('follow-up-cancelled','ISB_1089_CANCELLED IMPORT',3,true);
    await addEvent('follow-up-unrelated','ISB_1090_OFFICE EVENT',2);
    await addEvent('follow-up-later-stage','ISB_1068_DUPLICATE TEST CLIENT',3);
    await sync();
    assert.equal((await milestones('ISB-1042'))[0].note,'Teamup · IS-FOLLOW UP CALL');
    assert.equal((await milestones('ISB_1088'))[0].stage,'Proposal');
    assert.deepEqual(await milestones('ISB_1089'),[]);
    assert.deepEqual(await milestones('ISB_1090'),[]);
    assert.equal((await db.query("select stage from clients where isb='ISB_1068'")).rows[0].stage,'Net Metering');
    await as(office,"select project_workflow('back',$1)",[{client_id:client,expected_stage:'Proposal',target_stage:'Site Assessment'}]);
    await sync();
    assert.equal((await db.query('select stage from clients where id=$1',[client])).rows[0].stage,'Site Assessment');

    await addEvent('commercial-follow-up','ISB_1039_GUEVARRA RESIDENCE',4,false,'commercial');
    await addEvent('commercial-import','ISB_1091_COMMERCIAL IMPORT',4,false,'commercial');
    await addEvent('commercial-office','ISB_1092_COMMERCIAL OFFICE',2,false,'commercial');
    await db.query("select sync_teamup_follow_up('commercial',array[4])");
    assert.equal((await milestones('ISB-1039'))[0].note,'Teamup · IS-FOLLOW UP CALL');
    assert.equal((await milestones('ISB_1091'))[0].stage,'Proposal');
    assert.deepEqual(await milestones('ISB_1092'),[]);
    assert.deepEqual((await as('10000000-0000-4000-8000-000000000002','select client_progress($1) as milestones',['ISB_1091']))[0].milestones,[]);
  });
});
