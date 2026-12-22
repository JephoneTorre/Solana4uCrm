import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHmac} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {runInNewContext} from 'node:vm';
import {PGlite} from '@electric-sql/pglite';
import {createArchiveClient,runOnce,saveArchive} from '../archive/helper.mjs';
import {requestTeamup} from '../lib/teamup-api.ts';

const admin = '10000000-0000-4000-8000-000000000001';
const intake = '10000000-0000-4000-8000-000000000002';
const dispatch = '10000000-0000-4000-8000-000000000003';
const engineer = '10000000-0000-4000-8000-000000000004';
const client = '20000000-0000-4000-8000-000000000001';
const demoPassword = 'Solana4U-Demo!';
const fixture = 'Name: Elena Ramos\nContact: 0917 000 1042\nAddress: Pavia, Iloilo\nInterest: 5 kW hybrid solar\nVisit: Next Saturday morning';

test('CRM HTTP sample flow, access controls and durable integrations',async t=>{
  const scratch = await mkdtemp(path.join(os.tmpdir(),'s4u-crm-'));
  const dbDir = path.join(scratch,'demo');
  const archiveRoot = path.join(scratch,'04 ASB_LEADS');
  await mkdir(path.join(archiveRoot,'ISB-1042 Elena Ramos'),{recursive:true});
  const listener = net.createServer();
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  const port = listener.address().port;
  await new Promise(resolve=>listener.close(resolve));
  const origin = 'http://127.0.0.1:'+port;
  let server, logs='';
  async function start() {
    logs='';
    server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(port)],{
      env:{...process.env,CRM_MODE:'demo',CRM_DEMO_DIR:dbDir,ARCHIVE_TOKEN:'test-archive',
        PUBLIC_ORIGIN:origin,CRM_WORKER_TOKEN:'test-worker',TEAMUP_WEBHOOK_SECRET:'test-teamup-secret',
        TEAMUP_ISB_FIELDS:'{"general":"client_number"}',TEAMUP_TRANSPORT:'direct',NEXT_TELEMETRY_DISABLED:'1'},
      stdio:['ignore','pipe','pipe']
    });
    server.on('error',error=>logs+=error.message);
    for (const stream of [server.stdout,server.stderr]) stream.on('data',data=>logs+=data.toString());
    for (let attempt=0;attempt<120;attempt++) {
      if (server.exitCode!==null) break;
      try {if ((await fetch(origin+'/api/health',{signal:AbortSignal.timeout(1000)})).ok) return;}
      catch {}
      await delay(150);
    }
    throw new Error('Demo server did not start. Run npm run build first.\n'+logs);
  }
  async function stop() {
    if (server && server.exitCode===null && server.signalCode===null) {
      const exited = once(server,'exit');
      server.kill();
      await exited;
    }
  }
  t.after(async()=>{await stop();await rm(scratch,{recursive:true,force:true});});
  await start();
  const request = (route,body,cookie,headers={}) => fetch(origin+'/api/'+route,{
    method:body===undefined?'GET':'POST',
    headers:{...(cookie?{Cookie:cookie}:{}),...(body!==undefined?{'Content-Type':'application/json',Origin:origin}:{}),...headers},
    body:body===undefined?undefined:JSON.stringify(body)
  });
  async function expect(route,body,cookie,status,headers) {
    const result = await request(route,body,cookie,headers);
    const data = await result.json();
    assert.equal(result.status,status,JSON.stringify(data)+'\n'+logs);
    return data;
  }
  async function login(email) {
    const result = await request('auth/login',{email,password:demoPassword});
    const cookie = result.headers.get('set-cookie');
    assert.equal(result.status,200,JSON.stringify(await result.json())+'\n'+logs);
    assert.ok(cookie);
    return cookie.split(';')[0];
  }
  let sales,dispatcher,administrator,field;
  await t.test('only approved active employees can sign in and engineers only see assigned records',async()=>{
    await expect('snapshot',undefined,null,401);
    await expect('auth/login',{email:'intake@example.test',password:demoPassword},null,403,{Origin:'https://different.example'});
    await expect('auth/login',{email:'intake@example.test',password:'wrong-password'},null,401);
    await expect('auth/login',{email:'outsider@example.test',password:demoPassword},null,401);
    sales=await login('intake@example.test');
    dispatcher=await login('dispatch@example.test');
    administrator=await login('admin@example.test');
    field=await login('engineer@example.test');
    assert.equal((await expect('snapshot',undefined,field,200)).data.clients.some(row=>row.id===client),false);
    await expect('extract',{text:fixture},field,403);
    await expect('employees',{email:'tester@example.test',name:'Test User',role:'Engineer'},sales,403);
    const approved = await expect('employees',{email:'tester@example.test',name:'Test User',role:'Engineer'},administrator,200);
    const tester=await login('tester@example.test');
    await expect('write',{op:'employee',id:approved.id,active:false},administrator,201);
    await expect('snapshot',undefined,tester,401);
    await expect('auth/login',{email:'tester@example.test',password:demoPassword},null,401);
  });

  await t.test('admins can group new and existing accounts by team without changing their CRM roles',async()=>{
    const input={email:'team-member@example.test',name:'Team Member',role:'Dispatch',team:'Marketing'};
    await expect('employees',{...input,team:'Finance'},administrator,422);
    const {id}=await expect('employees',input,administrator,200);
    const member=await login(input.email);
    let {employee}=await expect('snapshot',undefined,member,200);
    assert.equal(employee.team,'Marketing');
    const assignment={op:'employee_team',id,team:'Admin'};
    await expect('write',assignment,member,403);
    await expect('write',assignment,administrator,201);
    const {team,...legacyInput}=input;
    await expect('employees',legacyInput,administrator,200);
    ({employee}=await expect('snapshot',undefined,member,200));
    assert.equal(employee.team,'Admin');
    assert.equal(employee.role,'Dispatch');
    const legacyAssignment={op:'employee_team',id:engineer,team:'Technical'};
    await expect('write',legacyAssignment,administrator,201);
    const {data}=await expect('snapshot',undefined,administrator,200);
    assert.equal(data.employees.find(person=>person.id===engineer).team,'Technical');
  });

  let task,visit,file;
  const date = {starts_at:'2027-01-12T09:00:00+08:00',ends_at:'2027-01-12T10:00:00+08:00'};
  const booking = {op:'visit',client_id:client,kind:'Site Assessment',engineer,calendar_ids:[1],address:'Pavia, Iloilo',notes:'Inspect roof',...date};
  const worker={Authorization:'Bearer test-worker'};
  const signedWebhook=(id,events,calendar='demo-teamup')=>{
    const raw=Buffer.from(JSON.stringify({id,calendar,dispatch:events}));
    return {raw:raw.toString('base64'),signature:createHmac('sha256','test-teamup-secret').update(raw).digest('hex')};
  };
  const bytes = Buffer.from('Sample site document\n');
  await t.test('extraction requires human approval, existing ISB match is explicit and no ID is invented',async()=>{
    const draft=await expect('extract',{text:fixture},sales,200);
    assert.equal(draft.name,'Elena Ramos');
    assert.ok(draft.uncertain.includes('proposed_visit'));
    assert.equal((await expect('snapshot',undefined,sales,200)).data.inquiries.length,0);
    const inquiry={op:'inquiry',source:'Messenger',raw_text:fixture,draft,isb:'isb-1042',matched_client:client,create_client:false};
    await expect('write',{...inquiry,approved:false},sales,422);
    await expect('write',{...inquiry,approved:true,matched_client:null,create_client:true},sales,409);
    const blankId={...inquiry,approved:true,isb:'',matched_client:null};
    assert.match((await expect('write',blankId,sales,409)).error,/A client with this name already exists \(ISB-1042\)/);
    const review=await expect('write',{...blankId,draft:{...draft,name:''}},sales,201);
    let snapshot=(await expect('snapshot',undefined,sales,200)).data;
    assert.equal(snapshot.inquiries[0].client_id,null);
    await expect('write',{...inquiry,id:review.id,approved:true},sales,201);
    snapshot=(await expect('snapshot',undefined,sales,200)).data;
    assert.equal(snapshot.inquiries[0].client_id,client);
    assert.equal(snapshot.clients.filter(row=>row.isb.toLowerCase()==='isb-1042').length,1);
    const duplicate={...inquiry,approved:true,isb:'ISB-1042',draft:{...draft,name:'  ELENA   RAMOS  '}};
    const reminder='An inquiry with this client name and ID already exists.';
    assert.equal((await expect('write',duplicate,sales,409)).error,'A client with this name and ID already exists (ISB-1042).');
    const pending=await expect('write',{...blankId,draft:{...draft,name:''}},sales,201);
    assert.equal((await expect('write',{...duplicate,id:pending.id},sales,409)).error,reminder);
    snapshot=(await expect('snapshot',undefined,sales,200)).data;
    assert.equal(snapshot.inquiries.filter(row=>row.client_id===client).length,1);
    assert.equal(snapshot.inquiries.find(row=>row.id===pending.id).client_id,null);
    task=await expect('write',{op:'task',client_id:client,title:'Collect electric bill',assignee:intake,due_date:'2027-01-11'},sales,201);
    await expect('write',{op:'task_status',id:task.id,status:'Pending',pending_reason:null,next_check:null},sales,422);
    await expect('write',{op:'task_status',id:task.id,status:'Pending',pending_reason:'Awaiting bill',next_check:'2027-01-12'},sales,201);
  });
  await t.test('another authorized employee can download while archive is pending',async()=>{
    file=await expect('write',{op:'file_prepare',client_id:client,name:'site.txt',size_bytes:bytes.length},sales,200);
    assert.equal((await fetch(origin+file.uploadUrl,{method:'POST',headers:{Cookie:sales},body:bytes})).status,200);
    assert.equal((await request('files/'+file.id,undefined,dispatcher)).status,404);
    await expect('files/'+file.id+'/complete',{},sales,200);
    const second = await request('files/'+file.id,undefined,dispatcher);
    assert.equal(second.status,200);
    assert.equal(await second.text(),bytes.toString());
    assert.equal((await request('files/'+file.id,undefined,field)).status,404);
    assert.equal((await request('files/'+file.id)).status,401);
    const entry=(await expect('snapshot',undefined,dispatcher,200)).data.files.find(item=>item.id===file.id);
    assert.equal(entry.archive_status,'Pending');
  });
  let followup;
  await t.test('confirm separate assessment and follow-up events on one ISB card and reschedule only the follow-up',async()=>{
    await expect('write',{...booking,confirmed:true},field,403);
    await expect('write',{...booking,confirmed:true,calendar_ids:[999]},sales,409);
    await expect('write',{...booking,confirmed:true,calendar_ids:[1,2]},sales,409);
    await expect('write',{...booking,confirmed:true,ends_at:booking.starts_at},sales,422);
    const created=await expect('write',{...booking,confirmed:false},dispatcher,201);
    const tentative=(await expect('snapshot',undefined,dispatcher,200)).data.visits.find(row=>row.id===created.id);
    assert.equal(tentative.status,'Tentative');
    assert.equal(tentative.teamup_id,null);
    assert.equal((await expect('snapshot',undefined,field,200)).data.visits.some(row=>row.id===created.id),false);
    await expect('write',{...booking,id:created.id,confirmed:true,expected_revision:tentative.revision},dispatcher,201);
    const first=(await expect('snapshot',undefined,dispatcher,200)).data.visits.find(row=>row.id===created.id);
    assert.ok(first.teamup_id,JSON.stringify(first));
    assert.notEqual(first.teamup_id,first.id);
    assert.equal(first.sync_status,'Synced');
    assert.equal(first.remote_title,'ISB-1042 | Site Assessment');
    assert.equal((await request('files/'+file.id,undefined,field)).status,200);
    const secondBooking={...booking,kind:'Follow-up Visit',confirmed:true};
    const second=await expect('write',secondBooking,dispatcher,201);
    const initial=(await expect('snapshot',undefined,dispatcher,200)).data.visits.find(row=>row.id===second.id);
    assert.notEqual(initial.teamup_id,first.teamup_id);
    assert.equal(initial.client_id,first.client_id);
    const edit={...secondBooking,id:second.id,expected_revision:initial.revision,
      starts_at:'2027-01-13T09:00:00+08:00',ends_at:'2027-01-13T10:00:00+08:00',address:'Follow-up street, Pavia'};
    await expect('write',edit,dispatcher,201);
    const snapshot=(await expect('snapshot',undefined,dispatcher,200)).data;
    visit=snapshot.visits.find(row=>row.id===first.id);
    followup=snapshot.visits.find(row=>row.id===second.id);
    assert.deepEqual(visit,first);
    assert.equal(followup.teamup_id,initial.teamup_id);
    assert.notEqual(followup.teamup_version,initial.teamup_version);
    assert.equal(new Date(followup.starts_at).toISOString(),'2027-01-13T01:00:00.000Z');
    await expect('write',edit,dispatcher,409);
    await expect('write',{...edit,expected_revision:followup.revision},field,403);
    await expect('write',{op:'retry_visit',id:followup.id},field,403);
    await expect('assessments/'+first.id,{assessment:{summary:'Roof assessed',recommended_kw:5}},field,200);
  });
  let lease;
  const archive = createArchiveClient({origin,token:'test-archive',allowLoopback:true});
  await t.test('an interrupted helper leaves a leased job and one local copy',async()=>{
    await expect('archive/claim',{},null,401);
    lease=await archive.claim();
    assert.equal(lease.file.id,file.id);
    await writeFile(path.join(archiveRoot,'ISB-1042 Elena Ramos','site.txt'),'Existing office copy');
    await saveArchive(archiveRoot,lease,await archive.file(lease));
    assert.equal(await archive.claim(),null);
  });
  await t.test('restart recovers the expired archive lease and reconciles an uncertain calendar create',async()=>{
    await stop();
    assert.equal(await runOnce(archive,archiveRoot).then(()=>false,()=>true),true);
    const db=await PGlite.create(path.join(dbDir,'postgres'));
    let uncertain,unmatched;
    try {
      assert.equal((await db.query('select event from demo_teamup where id=$1',[followup.teamup_id])).rows[0].event.location,'Follow-up street, Pavia');
      assert.equal((await db.query('select event from demo_teamup where id=$1',[visit.teamup_id])).rows[0].event.start_dt,date.starts_at);
      await db.query("update integration_jobs set lease_until=now()-interval '1 second' where id=$1",[lease.id]);
      await db.query("update demo_teamup set event=event||$2::jsonb,version=version+1 where id=$1",[visit.teamup_id,{
        start_dt:'2027-01-14T14:00:00+08:00',end_dt:'2027-01-14T15:00:00+08:00',location:'Updated Teamup address',custom:{zone:'west'}
      }]);
      uncertain=(await db.query("insert into visits(client_id,kind,engineer,calendar_ids,starts_at,ends_at,address) values($1,'Follow-up Visit',$2,array[1],$3,$4,'Pavia') returning id",
        [client,engineer,date.starts_at,date.ends_at])).rows[0].id;
      const remote='solana4u-'+uncertain;
      await db.query("insert into demo_teamup(remote_id,event) values($1,$2)",[remote,{
        title:'ISB-1042 | Follow-up Visit',start_dt:date.starts_at,end_dt:date.ends_at,subcalendar_ids:[1],location:'Pavia',who:'Nico Dela Cruz',remote_id:remote
      }]);
      await db.query("insert into integration_jobs(kind,resource_id,payload) values('teamup',$1,'{\"create_attempted\":true,\"calendar_id\":\"demo-teamup\"}')",[uncertain]);
      unmatched=(await db.query("insert into visits(client_id,kind,engineer,calendar_ids,starts_at,ends_at,address,sync_status) values($1,'Follow-up Visit',$2,array[1],$3,$4,'Pavia','Error') returning id",
        [client,engineer,date.starts_at,date.ends_at])).rows[0].id;
      await db.query("insert into integration_jobs(kind,resource_id,payload,state,error) values('teamup',$1,'{\"create_attempted\":true,\"calendar_id\":\"demo-teamup\"}','Error','Create outcome is uncertain')",[unmatched]);
      await assert.rejects(db.query("update visits set teamup_id=$1,teamup_calendar_id='demo-teamup' where id=$2",[visit.teamup_id,unmatched]),error=>error.code==='23505');
      await assert.rejects(db.query("insert into clients(isb,name) values('isb-1042','Duplicate')"),error=>error.code==='23505');
    } finally {await db.close();}
    await start();
    sales=await login('intake@example.test');
    dispatcher=await login('dispatch@example.test');
    await expect('write',{...booking,id:visit.id,confirmed:true,expected_version:visit.teamup_version},dispatcher,201);
    const conflict=(await expect('snapshot',undefined,dispatcher,200)).data.visits.find(row=>row.id===visit.id);
    assert.equal(conflict.sync_status,'Error');
    assert.match(conflict.sync_error,/^Conflict:/);
    const events=[{trigger:'event.modified',event:{id:visit.teamup_id}}];
    const valid=signedWebhook('mock-delivery',events);
    await expect('internal/teamup-inbound',valid,null,401);
    await expect('internal/teamup-inbound',{...valid,signature:'bad'},null,401,worker);
    await expect('internal/teamup-inbound',signedWebhook('wrong-calendar',events,'other-calendar'),null,403,worker);
    await expect('internal/teamup-inbound',valid,null,200,worker);
    await expect('internal/teamup-inbound',valid,null,200,worker);
    await expect('internal/tick',{},null,200,worker);
    assert.equal((await expect('snapshot',undefined,dispatcher,200)).data.visits.find(row=>row.id===visit.id).sync_status,'Error');
    await expect('write',{op:'reconcile',id:visit.id},dispatcher,201);
    await expect('write',{op:'retry_visit',id:unmatched},dispatcher,201);
    const updated=(await expect('snapshot',undefined,dispatcher,200)).data;
    assert.equal(updated.visits.find(row=>row.id===visit.id).address,'Updated Teamup address');
    assert.equal(updated.visits.find(row=>row.id===uncertain).sync_status,'Synced');
    assert.ok(updated.visits.find(row=>row.id===uncertain).teamup_id);
    assert.equal(updated.visits.find(row=>row.id===unmatched).teamup_id,null);
    assert.match(updated.visits.find(row=>row.id===unmatched).sync_error,/Create outcome is uncertain/);
    assert.equal(await runOnce(archive,archiveRoot),true);
    assert.equal(await runOnce(archive,archiveRoot),false);
    const folder=path.join(archiveRoot,'ISB-1042 Elena Ramos');
    const copies=await readdir(folder);
    assert.equal(copies.length,2);
    assert.equal(await readFile(path.join(folder,'site.txt'),'utf8'),'Existing office copy');
    assert.deepEqual(await readFile(path.join(folder,copies.find(name=>name!=='site.txt'))),bytes);
    const archived=(await expect('snapshot',undefined,sales,200)).data.files.find(item=>item.id===file.id);
    assert.equal(archived.archive_status,'Saved locally');
    await expect('write',{...booking,id:visit.id,confirmed:true,
      expected_version:updated.visits.find(row=>row.id===visit.id).teamup_version},dispatcher,201);
    await stop();
    const finalDb=await PGlite.create(path.join(dbDir,'postgres'));
    try {
      assert.equal((await finalDb.query('select count(*)::int as count from demo_teamup where remote_id=$1',['solana4u-'+uncertain])).rows[0].count,1);
      assert.deepEqual((await finalDb.query('select event from demo_teamup where id=$1',[visit.teamup_id])).rows[0].event.custom,{zone:'west'});
      assert.equal((await finalDb.query('select count(*)::int as count from demo_teamup where remote_id=$1',['solana4u-'+unmatched])).rows[0].count,0);
      assert.equal((await finalDb.query("select count(*)::int as count from integration_jobs where kind='inbound'")).rows[0].count,2);
      await finalDb.query('delete from demo_teamup where id=$1',[followup.teamup_id]);
    } finally {await finalDb.close();}
    await start();
    dispatcher=await login('dispatch@example.test');
    const synced=(await expect('snapshot',undefined,dispatcher,200)).data.visits.find(row=>row.id===visit.id);
    await expect('write',{op:'cancel_visit',client_id:client,id:visit.id,confirmed:true,expected_version:synced.teamup_version},dispatcher,201);
    const cancelled=(await expect('snapshot',undefined,dispatcher,200)).data.visits.find(row=>row.id===visit.id);
    assert.equal(cancelled.status,'Cancelled');
    assert.equal(cancelled.sync_status,'Synced');
    assert.equal(cancelled.teamup_id,visit.teamup_id);
    for (const [id,trigger] of [['removed','event.removed'],['late-edit','event.modified']]) {
      await expect('internal/teamup-inbound',signedWebhook(id,[{trigger,event:{id:followup.teamup_id}}]),null,200,worker);
      await expect('internal/tick',{},null,200,worker);
    }
    const removed=(await expect('snapshot',undefined,dispatcher,200)).data.visits.find(row=>row.id===followup.id);
    assert.equal(removed.status,'Cancelled');
    assert.equal(removed.sync_status,'Synced');
    assert.equal(removed.teamup_id,followup.teamup_id);
  });

  await t.test('six-calendar mirror reconciles imports, links, moves, retries, and view-only access',async()=>{
    administrator=await login('admin@example.test');
    dispatcher=await login('dispatch@example.test');
    field=await login('engineer@example.test');
    const ids=['ceramico','commercial','general','residential','services','technical'];
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(new Date());
    const future=new Date(today+'T12:00:00Z');
    future.setUTCDate(future.getUTCDate()+7);
    const end=future.toISOString().slice(0,10);
    const range='calendars?from='+today+'&to='+end;
    const read=(cookie=dispatcher)=>expect(range,undefined,cookie,200);
    const action=(payload,cookie=dispatcher,status=200)=>expect('calendars/event',payload,cookie,status);
    const first=await read();
    const staff=await expect('calendars/subcalendars?connection=general',undefined,dispatcher,200);
    assert.deepEqual(staff.subcalendars[0],{id:1,name:'JESSA',color:'#775293',readonly:false});
    assert.deepEqual(staff.subcalendars[1],{id:2,name:'Office',color:'#4fb5a1',readonly:false});
    assert.equal(first.connections.length,6);
    assert.equal(first.events.length,6);
    assert.equal(new Set(first.events.map(event=>event.teamup_id)).size,1,'Teamup event IDs may overlap across calendars');
    for (const id of ids) await expect('calendars/sync',{id},administrator,200);
    const second=await read();
    assert.deepEqual(second.events.map(event=>event.id),first.events.map(event=>event.id));
    assert.ok(second.events.find(event=>event.calendar_id==='general' && event.client_id===null));
    assert.ok((await read(administrator)).connections.every(connection=>connection.last_sync_at));
    const internal=second.events.find(event=>event.calendar_id==='general');
    const details={...internal.details,title:'Site assessment',start_dt:end+'T13:00:00+08:00',end_dt:end+'T14:00:00+08:00'};
    await expect('calendars/sync',{id:'general'},field,403);
    await action({op:'save',calendar_id:'general',details},field,403);
    const permission=await read(field);
    assert.equal(permission.events.length,6);
    assert.ok(permission.connections.every(connection=>!connection.can_edit && connection.provider_id===undefined));
    const create={op:'save',request_id:'f9939441-e206-4e84-b0b1-a9095d13070e',calendar_id:'residential',client_id:client,details};
    const {id:residentialId,sync}=await action(create);
    assert.deepEqual(sync,{status:'Synced'});
    assert.deepEqual(await action(create),{id:residentialId,sync:{status:'Synced'}});
    const technicalId=(await action({op:'save',calendar_id:'technical',client_id:client,details:{...details,title:'Follow-up visit'}})).id;
    const moveTarget=(await action({op:'save',calendar_id:'services',details:{...details,title:'Partial move test'}})).id;
    const linked=(await expect(range+'&client='+client,undefined,dispatcher,200)).events;
    assert.equal(linked.length,2);
    const initial=linked.find(event=>event.id===residentialId);
    const followup=linked.find(event=>event.id===technicalId);
    assert.ok(initial.teamup_id && followup.teamup_id && initial.teamup_id!==followup.teamup_id);
    const edit={op:'save',id:initial.id,revision:initial.revision,calendar_id:'residential',
      details:{...initial.details,start_dt:end+'T14:00:00+08:00',end_dt:end+'T15:00:00+08:00'}};
    await action(edit,field,403);
    await action(edit);
    let snapshot=await read();
    const rescheduled=snapshot.events.find(event=>event.id===residentialId);
    assert.equal(rescheduled.teamup_id,initial.teamup_id);
    assert.equal(rescheduled.details.start_dt,end+'T06:00:00.000Z');
    assert.deepEqual(snapshot.events.find(event=>event.id===technicalId),followup);
    await action(edit,dispatcher,409);
    const linkedPopup='calendars/event?id='+residentialId;
    assert.equal((await expect(linkedPopup,undefined,field,200)).connection.can_edit,false);
    await expect(linkedPopup,undefined,null,401);
    const filePayload={op:'calendar_event_file_prepare',event_id:residentialId,name:'site-photo.png',size_bytes:4};
    await expect('write',filePayload,field,403);
    await expect('calendars/comment',{id:residentialId,content:'View-only comment'},field,403);
    await expect('calendars/comment',{id:residentialId,content:'Bring ladder'},dispatcher,200);
    const file=(await expect('write',filePayload,dispatcher,200));
    const upload=await fetch(new URL(file.uploadUrl,origin),{method:'POST',headers:{Cookie:dispatcher,Origin:origin},body:'test'});
    assert.equal(upload.status,200);
    await expect('files/'+file.id+'/complete',{},dispatcher,200);
    const eventPopup=await expect(linkedPopup,undefined,dispatcher,200);
    assert.equal(eventPopup.event.teamup_id,initial.teamup_id);
    assert.equal(eventPopup.history[0].current_status,'Synced');
    assert.equal(eventPopup.comments[0].body,'Bring ladder');
    assert.deepEqual(eventPopup.files,[{id:file.id,name:'site-photo.png',archive_status:'Pending',client_linked:true}]);
    const downloaded=await request('files/'+file.id,undefined,dispatcher);
    assert.equal(await downloaded.text(),'test');
    const clientSnapshot=(await expect('snapshot',undefined,dispatcher,200)).data;
    assert.equal(clientSnapshot.files.find(item=>item.id===file.id).client_id,client);
    assert.ok((await expect('snapshot',undefined,administrator,200)).data.jobs.some(job=>job.kind==='archive'&&job.resource_id===file.id));
    const closed=(await action({op:'save',calendar_id:'services',details:{
      ...details,title:'Office closed',all_day:true,start_dt:end,end_dt:end}})).id;
    assert.equal((await read()).events.find(event=>event.id===closed).details.start_dt,end);
    await action({op:'save',id:closed,revision:(await read()).events.find(event=>event.id===closed).revision,
      calendar_id:'commercial',details:{...details,title:'Office closed',all_day:true,start_dt:end,end_dt:end}},dispatcher,409);
    await action({op:'save',id:closed,revision:(await read()).events.find(event=>event.id===closed).revision,
      calendar_id:'commercial',confirmed:true,details:{...details,title:'Office closed',all_day:true,start_dt:end,end_dt:end}});
    assert.equal((await read()).events.find(event=>event.id===closed).calendar_id,'commercial');

    await stop();
    const db=await PGlite.create(path.join(dbDir,'postgres'));
    let failedId,jobId;
    try {
      await db.query("update demo_calendar_teamup set data=jsonb_set(data,'{location}',to_jsonb('Guimaras test site'::text)),version=version+1,changed_at=now() where calendar_id='technical' and event_id=$1",[followup.teamup_id]);
      await db.query("update demo_calendar_teamup set data=jsonb_set(data,'{location}',to_jsonb('Teamup changed first'::text)),version=version+1,changed_at=now() where calendar_id='general' and event_id=$1",[internal.teamup_id]);
      await db.query("update demo_calendar_teamup set deleted=true,version=version+1,changed_at=now() where calendar_id='ceramico' and event_id='sample-1'");
      assert.equal((await db.query("select data->>'start_dt' as start from demo_calendar_teamup where calendar_id='residential' and event_id=$1",[initial.teamup_id])).rows[0].start,end+'T14:00:00+08:00');
      assert.equal((await db.query("select count(*)::int count from demo_calendar_teamup where calendar_id='services' and deleted")).rows[0].count,1);
      failedId=(await db.query("insert into calendar_events(calendar_id,details,sync_status,sync_error) values('general',$1,'Failed','Create outcome is uncertain') returning id",[details])).rows[0].id;
      jobId=(await db.query("insert into integration_jobs(kind,resource_id,payload,state) values('calendar-write',$1,'{\"calendar_id\":\"general\",\"destination\":\"general\",\"operation\":\"create\",\"create_attempted\":true}','Error') returning id",[failedId])).rows[0].id;
      await db.query("insert into demo_calendar_teamup(calendar_id,data) values('general',$1)",[{...details,remote_id:'s4u-event-'+failedId+'-'+jobId}]);
      const move=(await db.query("insert into integration_jobs(kind,resource_id,state,payload) values('calendar-write',$1,'Error','{\"operation\":\"move\",\"calendar_id\":\"services\",\"destination\":\"technical\",\"create_attempted\":true}') returning id",[moveTarget])).rows[0].id;
      const [source]=(await db.query("update demo_calendar_teamup set version=version+1 where event_id=(select teamup_id from calendar_events where id=$1) returning data",[moveTarget])).rows;
      const copy=(await db.query("insert into demo_calendar_teamup(calendar_id,data) values('technical',$1) returning event_id",[{...source.data,remote_id:'s4u-event-'+moveTarget+'-'+move}])).rows[0].event_id;
      await db.query("update integration_jobs set payload=payload||jsonb_build_object('copied_id',$2::text,'copied_version','1') where id=$1",[move,copy]);
      await db.query("update calendar_events set sync_status='Failed',conflict='{\"partial\":true}' where id=$1",[moveTarget]);
    } finally {await db.close();}
    await start();
    dispatcher=await login('dispatch@example.test');
    const beforeImport=await expect('calendars/event?id='+internal.id,undefined,dispatcher,200);
    assert.equal(beforeImport.event.revision,internal.revision);
    assert.notEqual(beforeImport.teamup.version,beforeImport.event.version);
    const payload=Buffer.from(JSON.stringify({id:'mirror-delivery',calendar:'mocktechnical',dispatch:[
      {trigger:'event.modified',event:{id:followup.teamup_id}}
    ]},null,2));
    const delivery={raw:payload.toString('base64'),signature:createHmac('sha256','mock-technical').update(payload).digest('hex')};
    await expect('internal/teamup-inbound',{...delivery,signature:'bad'},null,401,worker);
    const directWebhook=(signature)=>fetch(origin+'/api/teamup/webhook',{method:'POST',
      headers:{'Content-Type':'application/json','Teamup-Signature':signature},body:payload});
    assert.equal((await directWebhook('f'.repeat(64))).status,401);
    assert.equal((await directWebhook(delivery.signature)).status,200);
    await expect('internal/teamup-inbound',delivery,null,200,worker);
    await expect('internal/calendar-tick',{},null,200,worker);
    snapshot=await read();
    const inbound=snapshot.events.find(event=>event.id===technicalId);
    assert.equal(inbound.details.location,'Guimaras test site');
    assert.equal(inbound.client_id,client);
    assert.equal(inbound.version,String(Number(followup.version)+1));
    const local=await action({op:'save',id:internal.id,revision:internal.revision,calendar_id:'general',
      details:{...internal.details,location:'CRM changed second'}});
    let conflict=(await read()).events.find(event=>event.id===local.id);
    assert.equal(conflict.sync_status,'Failed');
    assert.equal(conflict.details.location,'CRM changed second');
    assert.equal(conflict.conflict.details.location,'Teamup changed first');
    await action({op:'accept_remote',id:local.id,revision:conflict.revision});
    assert.equal((await read()).events.find(event=>event.id===local.id).details.location,'Teamup changed first');
    const failed=snapshot.events.find(event=>event.id===failedId);
    assert.equal(failed.sync_status,'Failed');
    await action({op:'retry',id:failed.id,revision:failed.revision});
    assert.equal((await read()).events.find(event=>event.id===failedId).sync_status,'Synced');
    const partial=(await read()).events.find(event=>event.id===moveTarget);
    await action({op:'retry',id:partial.id,revision:partial.revision});
    const afterPartial=(await read()).events.find(event=>event.id===moveTarget);
    assert.equal(afterPartial.calendar_id,'services');
    assert.equal(afterPartial.sync_status,'Failed');
    assert.equal(afterPartial.conflict.partial,true);
    administrator=await login('admin@example.test');
    await expect('calendars/sync',{id:'ceramico'},administrator,200);
    assert.ok((await read()).events.find(event=>event.calendar_id==='ceramico' && event.teamup_id==='sample-1').cancelled);
    await stop();
    const final=await PGlite.create(path.join(dbDir,'postgres'));
    try {
      assert.equal((await final.query("select count(*)::int count from integration_jobs where kind='calendar-read' and payload->>'remote_id'=$1",[followup.teamup_id])).rows[0].count,1);
      assert.equal((await final.query("select count(*)::int count from integration_jobs where kind='calendar-write' and resource_id=$1",[technicalId])).rows[0].count,1);
      assert.equal((await final.query("select count(*)::int count from demo_calendar_teamup where data->>'remote_id'=$1",['s4u-event-'+failedId+'-'+jobId])).rows[0].count,1);
      assert.equal((await final.query("select deleted from demo_calendar_teamup where event_id=(select teamup_id from calendar_events where id=$1)",[moveTarget])).rows[0].deleted,false);
    } finally {await final.close();}
  });

  await t.test('calendar worker releases expired scans and imports the JESSA event in the PHT week',async()=>{
    const db=await PGlite.create(path.join(dbDir,'postgres'));
    let exhausted;
    try {
      await db.query("update calendar_connections set subcalendars=array[1,2,3,4,5],writes_enabled=false where id='general'");
      await db.query("insert into demo_calendar_teamup(calendar_id,event_id,data) values('general','jessa-dec-9',$1)",[{
        title:'JESSA morning event',start_dt:'2026-12-09T07:30:00+08:00',end_dt:'2026-12-09T08:30:00+08:00',
        subcalendar_ids:[5],all_day:false,who:'JESSA',comments_enabled:true,comments_visibility:'all_users',
        notes:'<p>Site notes</p><img src="https://files.teamup.com/example.jpg?first=1&amp;second=2" alt="Site photo" onerror="bad()"><img src="https://files.teamup.com.example.test/wrong.jpg">',
        comments:[{id:7,name:'Teamup Dispatch',message:'<p>Layout approved</p>',creation_dt:'2026-12-09T08:30:00+08:00',email:'private@example.test'}]
      }]);
      await db.query("insert into demo_calendar_teamup(calendar_id,event_id,data) values('general','jessa-all-day',$1)",[{
        title:'JESSA all-day event',start_dt:'2026-12-10T00:00:00',end_dt:'2026-12-10T23:59:59',
        subcalendar_ids:[5],all_day:true,who:'JESSA',custom:{client_number:'ISB-00070'},comments_enabled:true,
        comments_visibility:'modifiers_only',comments:[{id:8,name:'Teamup Dispatch',message:'Private comment',creation_dt:'2026-12-09T08:30:00+08:00'}]
      }]);
      exhausted=(await db.query(`insert into integration_jobs(kind,resource_id,payload,state,attempts,lease_until,lease_token)
        values('calendar-scan',gen_random_uuid(),'{"calendar_id":"general"}','Running',4,now()-interval '1 minute',gen_random_uuid())
        returning id`)).rows[0].id;
      await db.query(`insert into integration_jobs(kind,resource_id,payload,state,attempts)
        values('calendar-scan',gen_random_uuid(),'{"calendar_id":"general","first_day":"2026-12-06","last_day":"2026-12-12"}','Running',1)`);
      await db.query("insert into demo_calendar_teamup(calendar_id,event_id,data) values('services','merge-error-fixture',$1)",[{
        title:'Merge error fixture',start_dt:'2026-12-09T09:00:00+08:00',end_dt:'2026-12-09T10:00:00+08:00',
        subcalendar_ids:[1],all_day:false
      }]);
      await db.exec(`create function reject_fixture_merge() returns trigger language plpgsql as $$
        begin
          if new.teamup_id='merge-error-fixture' then raise exception 'Test failure saving imported event'; end if;
          return new;
        end $$;
        create trigger reject_fixture_merge before insert on calendar_events for each row execute function reject_fixture_merge();
        insert into integration_jobs(kind,resource_id,payload)
          values('calendar-read',gen_random_uuid(),'{"calendar_id":"services","remote_id":"merge-error-fixture"}');`);
    } finally {await db.close();}

    await start();
    const adminCookie=await login('admin@example.test');
    const fieldCookie=await login('engineer@example.test');
    await expect('internal/calendar-tick',{},null,200,{Authorization:'Bearer test-worker'});
    await expect('calendars/sync',undefined,fieldCookie,403);
    const status=await expect('calendars/sync',undefined,adminCookie,200);
    assert.equal(status.sync_activity.general,undefined);
    assert.match(status.connections.find(c=>c.id==='general').sync_error,/lease expired/);
    const week=await expect('calendars?from=2026-12-06&to=2026-12-12',undefined,fieldCookie,200);
    assert.equal(week.connections.find(c=>c.id==='general').can_edit,false);
    const event=week.events.find(event=>event.teamup_id==='jessa-dec-9');
    assert.equal(event.sync_status,'Synced');
    assert.equal(event.details.start_dt,'2026-12-08T23:30:00.000Z');
    assert.deepEqual(event.details.subcalendar_ids,[5]);
    const details=await expect('calendars/event?id='+event.id,undefined,fieldCookie,200);
    assert.deepEqual(details.teamup.images,[{src:'https://files.teamup.com/example.jpg?first=1&second=2',alt:'Site photo'}]);
    assert.deepEqual(details.teamup.comments,[{id:'7',actor:'Teamup Dispatch',body:'Layout approved',created_at:'2026-12-09T08:30:00+08:00',images:[]}]);
    const allDay=week.events.find(event=>event.teamup_id==='jessa-all-day');
    assert.equal(allDay.details.start_dt,'2026-12-10');
    assert.equal(allDay.details.end_dt,'2026-12-10');
    const restricted=await expect('calendars/event?id='+allDay.id,undefined,fieldCookie,200);
    assert.equal(restricted.teamup.comments,undefined);
    const {cards}=await expect('clients',undefined,fieldCookie,200);
    const imported=cards.find(card=>card.isb==='ISB-00070');
    assert.equal(imported.stage,null);
    assert.equal(imported.visits[0].teamup_id,'jessa-all-day');
    assert.equal((await expect('calendars/sync',{id:'general'},adminCookie,200)).queued,1);
    await stop();

    const final=await PGlite.create(path.join(dbDir,'postgres'));
    try {
      const {state,lease_token}= (await final.query('select state,lease_token from integration_jobs where id=$1',[exhausted])).rows[0];
      assert.equal(state,'Error');
      assert.equal(lease_token,null);
      assert.equal((await final.query("select count(*)::int as count from calendar_events where calendar_id='general' and teamup_id='jessa-dec-9'")).rows[0].count,1);
      const failed=(await final.query("select state,lease_token,error from integration_jobs where payload->>'remote_id'='merge-error-fixture'")).rows[0];
      assert.deepEqual(failed,{state:'Queued',lease_token:null,error:'The calendar worker could not save the Teamup events.'});
    } finally {await final.close();}
  });
  await t.test('Residential DONE reminders use the calendar snapshot when the new function is missing',async()=>{
    await stop();
    const db=await PGlite.create(path.join(dbDir,'postgres'));
    let waitingId;
    try {
      await db.exec(`create or replace function public.residential_done_events() returns jsonb
        language plpgsql as $$ begin raise undefined_function; end $$`);
      const details={title:'**DONE**ASB_90801_Test handoff',start_dt:'2025-11-24',end_dt:'2025-11-24',
        all_day:true,location:'Iloilo City',subcalendar_ids:[1]};
      for (const calendar of ['residential','technical']) {
        const [{id}]=(await db.query(`insert into calendar_events(calendar_id,teamup_id,details,baseline,sync_status)
          values($1,'fallback-reminder',$2,$2,'Synced') returning id`,[calendar,details])).rows;
        if (calendar==='residential') waitingId=id;
      }
    } finally {await db.close();}
    await start();
    const cookie=await login('dispatch@example.test');
    const reminders=await expect('calendars/installation-reminders',undefined,cookie,200);
    assert.ok(reminders.some(item=>item.id===waitingId && item.isb==='ASB_90801'));
  });
});

test('minute change polling preserves its cursor and leaves the full scan on its own schedule',async()=>{
  const db=await PGlite.create();
  try {
    for (const file of ['demo/auth.sql','supabase/migrations/202612080001_crm.sql','supabase/migrations/202612080002_operations.sql',
      'supabase/migrations/202612080006_teamup_visits.sql','supabase/migrations/202612080007_calendar_mirror.sql',
      'supabase/migrations/202612090008_calendar_sync_recovery.sql','supabase/migrations/202612090009_calendar_change_polling.sql']) {
      await db.exec(await readFile(file,'utf8'));
    }
    const query=async (sql,args)=>(await db.query(sql,args)).rows[0];
    await db.exec(`update calendar_connections set enabled=true,provider_id='mockgeneral',subcalendars=array[5],
      next_sync_at=now()+interval '25 minutes' where id='general';
      insert into integration_jobs(kind,resource_id,state,created_at,payload) values
        ('calendar-scan',gen_random_uuid(),'Done',now()-interval '5 minutes','{"calendar_id":"general","changed_since":1}'),
        ('calendar-scan',gen_random_uuid(),'Error',now()-interval '70 seconds','{"calendar_id":"general","changed_since":2}'),
        ('calendar-scan',gen_random_uuid(),'Queued',now()-interval '6 minutes',jsonb_build_object(
          'calendar_id','general','first_day',(now() at time zone 'Asia/Manila')::date,
          'last_day',(now() at time zone 'Asia/Manila')::date+6));`);
    const {epoch}=await query(`select floor(extract(epoch from created_at-interval '15 seconds'))::bigint::text as epoch
      from integration_jobs where state='Done'`);
    for (let i=0;i<2;i++) assert.equal((await query('select public.queue_calendar_scans() as queued')).queued,0);
    assert.equal((await query(`select count(*)::int as count from integration_jobs where state='Queued' and payload ? 'changed_since'`)).count,1);
    const {job}=await query('select public.claim_calendar_work() as job');
    assert.equal(String(job.payload.changed_since),epoch);
    assert.equal((await query('select public.finish_calendar_work($1,$2,$3) as acknowledged',[job.id,job.lease_token,{events:[]}])).acknowledged,true);
    await query('select public.queue_calendar_scans()');
    assert.equal((await query(`select count(*)::int as count from integration_jobs where payload ? 'changed_since'`)).count,3);
    assert.equal((await query(`select count(*)::int as count from integration_jobs where payload ? 'first_day'`)).count,1);
  } finally {await db.close();}
});

test('direct Teamup transport sends credentials, dates and versioned event requests',async()=>{
  const calls=[];
  const mock=async (url,options)=>{
    calls.push({url,options});
    return new Response(null,{status:204});
  };
  const key='ksTestCal',token='test-token';
  const event={id:'12345',version:'v4',start_dt:'2027-01-01T10:00:00+08:00'};
  for (const [input,method,path] of [
    [{operation:'list',start_day:'2027-01-01',end_day:'2027-01-07'},'GET','/events'],
    [{operation:'changes',changed_since:123},'GET','/events'],
    [{operation:'subcalendars'},'GET','/subcalendars'],
    [{operation:'create',event},'POST','/events'],
    [{operation:'update',id:'12345',event},'PUT','/events/12345'],
    [{operation:'delete',id:'12345',event},'DELETE','/events/12345']
  ]) {
    assert.equal((await requestTeamup(key,token,input,mock)).status,204);
    const {url,options}=calls.at(-1);
    assert.equal(url.origin,'https://api.teamup.com');
    assert.equal(url.pathname,'/'+key+path);
    assert.equal(options.method,method);
    assert.equal(options.headers['Teamup-Token'],token);
    assert.equal(options.redirect,'error');
    if (input.operation==='list') assert.equal(url.searchParams.get('endDate'),'2027-01-07');
    if (input.operation==='changes') assert.equal(url.searchParams.get('modifiedSince'),'123');
    if (method==='PUT' || method==='POST') {
      assert.equal(url.searchParams.get('inputFormat'),'html');
      assert.deepEqual(JSON.parse(options.body),event);
    }
    if (method==='DELETE') assert.equal(url.searchParams.get('version'),'v4');
  }
  await assert.rejects(requestTeamup('../unsafe',token,{operation:'subcalendars'},mock),/Invalid Teamup/);
  assert.equal(calls.length,6);
});

test('production Storage migration enforces bucket and file authorization',async t=>{
  const db=await PGlite.create();
  t.after(()=>db.close());
  for (const file of ['demo/auth.sql','supabase/migrations/202612080001_crm.sql','supabase/migrations/202612080002_operations.sql','demo/sample.sql']) {
    await db.exec(await readFile(file,'utf8'));
  }
  await db.exec(`
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit integer);
    create table storage.objects(bucket_id text,name text,metadata jsonb,primary key(bucket_id,name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated,anon;
    grant select,insert on storage.objects to authenticated,anon;
  `);
  await db.exec(await readFile('supabase/migrations/202612080003_storage.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/202612080004_inquiry_attachments.sql','utf8'));
  await db.exec(await readFile('supabase/migrations/202612080005_client_stage.sql','utf8'));
  for (const file of ['202612080006_teamup_visits.sql','202612080007_calendar_mirror.sql',
    '202612090008_calendar_sync_recovery.sql','202612090009_calendar_change_polling.sql','202612090010_calendar_event_popup.sql']) {
    await db.exec(await readFile('supabase/migrations/'+file,'utf8'));
  }
  function as(id,sql,args) {
    return db.transaction(async tx=>{
      await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[id || '']);
      await tx.exec(id?'set local role authenticated':'set local role anon');
      return tx.query(sql,args);
    });
  }
  const prepared=(await as(intake,'select crm_write($1,$2) as id',['file_prepare',{client_id:client,name:'bill.pdf',size_bytes:10}])).rows[0].id;
  const key=client+'/'+prepared;
  const upload="insert into storage.objects(bucket_id,name,metadata) values('crm-files',$1,'{\"size\":10}')";
  const download="select name from storage.objects where bucket_id='crm-files' and name=$1";
  await assert.rejects(as(dispatch,upload,[key]),error=>error.code==='42501');
  await assert.rejects(as(intake,upload,[client+'/random-file']),error=>error.code==='42501');
  await as(intake,upload,[key]);
  assert.equal((await as(dispatch,download,[key])).rows.length,0);
  assert.equal((await db.query('select recover_uploads() as count')).rows[0].count,1);
  assert.equal((await db.query('select recover_uploads() as count')).rows[0].count,0);
  assert.equal((await as(dispatch,download,[key])).rows.length,1);
  assert.equal((await as(engineer,download,[key])).rows.length,0);
  assert.equal((await as(null,download,[key])).rows.length,0);
  const draft={name:'Elena Ramos',contact:'',address:'',interest:'',notes:'',proposed_visit:'',uncertain:[]};
  const inquiry={source:'Messenger',raw_text:'Demo message',draft,isb:'',matched_client:null,approved:true,create_client:false};
  const inquiryId=(await as(intake,'select crm_write($1,$2) as id',['inquiry',inquiry])).rows[0].id;
  await assert.rejects(as(engineer,'select prepare_inquiry_file($1,$2,$3)',[inquiryId,'test.pdf',10]),error=>error.code==='42501');
  const attachment=(await as(intake,'select prepare_inquiry_file($1,$2,$3) as id',[inquiryId,'test.pdf',10])).rows[0].id;
  const inquiryKey=inquiryId+'/'+attachment;
  await as(intake,upload,[inquiryKey]);
  await db.query('select finalize_file($1,$2)',[attachment,intake]);
  assert.equal((await as(dispatch,download,[inquiryKey])).rows.length,1);
  assert.equal((await as(engineer,download,[inquiryKey])).rows.length,0);
  assert.equal((await db.query("select count(*)::int as count from integration_jobs where resource_id=$1",[attachment])).rows[0].count,0);
  await as(intake,'select crm_write($1,$2)',['inquiry',{...inquiry,id:inquiryId,isb:'ISB-1042',matched_client:client}]);
  assert.equal((await db.query("select client_id from public.files where id=$1",[attachment])).rows[0].client_id,client);
  assert.equal((await db.query("select count(*)::int as count from integration_jobs where kind='archive' and resource_id=$1",[attachment])).rows[0].count,1);
  await assert.rejects(as(engineer,'select set_client_stage($1,$2)',[client,'Proposal']),error=>error.code==='42501');
  await as(intake,'select set_client_stage($1,$2)',[client,'Proposal']);
  assert.deepEqual((await db.query('select stage,address from clients where id=$1',[client])).rows[0],{stage:'Proposal',address:'Pavia, Iloilo'});
  await db.exec(`update calendar_connections set provider_id='sample',subcalendars=array[1],enabled=true,writes_enabled=true,
    view_roles=array['Sales/Intake','Dispatch']::employee_role[],edit_roles=array['Sales/Intake']::employee_role[] where id='general'`);
  const event=(await db.query("insert into calendar_events(calendar_id,details) values('general','{}') returning id")).rows[0].id;
  const eventFile=(await as(intake,'select prepare_calendar_event_file($1,$2,$3) as id',[event,'event.txt',10])).rows[0].id;
  await assert.rejects(as(dispatch,'select prepare_calendar_event_file($1,$2,$3)',[event,'forbidden.txt',10]),error=>error.code==='42501');
  await db.exec("update calendar_connections set writes_enabled=false where id='general'");
  await assert.rejects(as(intake,upload,[event+'/'+eventFile]),error=>error.code==='42501');
  await db.exec("update calendar_connections set writes_enabled=true where id='general'");
  await as(intake,upload,[event+'/'+eventFile]);
  await db.query('select finalize_file($1,$2)',[eventFile,intake]);
  assert.equal((await as(dispatch,download,[event+'/'+eventFile])).rows.length,1);
  assert.equal((await as(engineer,download,[event+'/'+eventFile])).rows.length,0);
  await as(admin,'select crm_write($1,$2)',['employee',{id:dispatch,active:false}]);
  assert.equal((await as(dispatch,download,[key])).rows.length,0);
  assert.equal((await db.query("select count(*)::int as count from integration_jobs where kind='archive'")).rows[0].count,2);
});

test('n8n workflow expressions map the documented Teamup routes and structured AI input',async()=>{
  const load = async name=>JSON.parse(await readFile('n8n/'+name+'.json','utf8'));
  const evaluate = (expression,scope)=>runInNewContext('('+expression.slice(3,-2).trim()+')',scope);
  const transport=await load('teamup-events');
  const fields=transport.nodes.find(node=>node.type.endsWith('.set')).parameters.assignments.assignments;
  const http=transport.nodes.find(node=>node.type.endsWith('.httpRequest')).parameters;
  const defaults={calendar:'test-calendar',id:'12345',remote_id:'solana4u-visit-1',start_day:'2027-01-11',end_day:'2027-01-13',
    event:{id:'12345',remote_id:'original-remote-id',title:'ISB-1042 | Site Assessment',version:'abc',start_dt:'2027-01-12T09:00:00+08:00',
      end_dt:'2027-01-12T10:00:00+08:00',location:'Pavia, Iloilo',who:'Nico',notes:'Site visit',subcalendar_ids:[1]}};
  for (const [operation,method,suffix] of [
    ['lookup','GET','/events?startDate=2027-01-11&endDate=2027-01-13&format=html'],['get','GET','/events/12345?format=html'],
    ['update','PUT','/events/12345?inputFormat=html&format=html'],
    ['delete','DELETE','/events/12345?version=abc']
  ]) {
    const mapped=Object.fromEntries(fields.map(field=>[field.name,evaluate(field.value,{$json:{body:{...defaults,operation}}})]));
    assert.equal(evaluate(http.method,{$json:mapped}),method);
    assert.equal(evaluate(http.url,{$json:mapped}),'https://api.teamup.com/test-calendar'+suffix);
    if (operation==='update') assert.deepEqual(JSON.parse(evaluate(http.jsonBody,{$json:mapped})),defaults.event);
  }
  const lookup=transport.nodes.find(node=>node.type.endsWith('.respondToWebhook')).parameters.responseBody;
  const lookupScope={ $:()=>({item:{json:{...defaults,operation:'lookup'}}}) };
  assert.equal(evaluate(lookup,{...lookupScope,$json:{statusCode:404,body:{}}}).matched,undefined);
  assert.equal(evaluate(lookup,{...lookupScope,$json:{statusCode:200,body:{events:[]}}}).matched,false);
  assert.equal(evaluate(lookup,{...lookupScope,$json:{statusCode:200,body:{events:[{remote_id:defaults.remote_id},{remote_id:defaults.remote_id}]}}}).status,409);
  const create=await load('teamup-create');
  const createFields=create.nodes.find(node=>node.type.endsWith('.set')).parameters.assignments.assignments;
  const createHttp=create.nodes.find(node=>node.type.endsWith('.httpRequest')).parameters;
  const mapped=Object.fromEntries(createFields.map(field=>[field.name,evaluate(field.value,{$json:{body:defaults}})]));
  assert.equal(create.nodes[0].parameters.path,'crm-teamup-create');
  assert.equal(createHttp.method,'POST');
  assert.equal(evaluate(createHttp.url,{$json:mapped}),'https://api.teamup.com/test-calendar/events?inputFormat=html&format=html');
  const {id,version,...editable}=defaults.event;
  assert.deepEqual(JSON.parse(evaluate(createHttp.jsonBody,{$json:mapped})),{
    ...editable,remote_id:defaults.remote_id,all_day:false,signup_enabled:false,comments_enabled:false
  });
  const extraction=await load('messenger-extraction');
  const ai=extraction.nodes.find(node=>node.type.endsWith('.httpRequest')).parameters;
  const input=JSON.parse(evaluate(ai.jsonBody,{$json:{body:{text:fixture,model:'test-model'}}}));
  assert.equal(input.model,'test-model');
  assert.equal(input.messages[1].content,fixture);
  assert.equal(input.response_format.json_schema.strict,true);
  const webhook=(await load('teamup-inbound')).nodes[0];
  assert.equal(webhook.parameters.options.rawBody,true);
  assert.equal(webhook.parameters.path,'teamup-changes');
  const mirror=await load('teamup-calendar-mirror');
  const mirrorHttp=mirror.nodes.find(node=>node.type.endsWith('.httpRequest')).parameters;
  const mirrorFields=mirror.nodes.find(node=>node.type.endsWith('.set')).parameters.assignments.assignments;
  for (const [operation,method,suffix] of [
    ['list','GET','/events?startDate=2027-01-11&endDate=2027-01-13&tz=Asia%2FManila&format=html'],
    ['changes','GET','/events?modifiedSince=100&tz=Asia%2FManila&format=html'],
    ['create','POST','/events?inputFormat=html&format=html&tz=Asia%2FManila'],
    ['update','PUT','/events/12345?inputFormat=html&format=html&tz=Asia%2FManila'],
    ['delete','DELETE','/events/12345?version=abc']
  ]) {
    const body={...defaults,operation,changed_since:100,event:{...defaults.event,all_day:true}};
    const fields=Object.fromEntries(mirrorFields.map(field=>[field.name,evaluate(field.value,{$json:{body}})]));
    assert.equal(evaluate(mirrorHttp.url,{$json:fields}),'https://api.teamup.com/test-calendar'+suffix);
    assert.equal(evaluate(mirrorHttp.method,{$json:fields}),method);
    if (['create','update'].includes(operation)) assert.deepEqual(JSON.parse(evaluate(mirrorHttp.jsonBody,{$json:fields})),body.event);
  }
});
