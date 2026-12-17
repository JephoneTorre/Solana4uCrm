import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,readdir,writeFile,rm} from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {AssessmentDrive,archiveAssessment} from '../lib/field-drive.ts';

const engineer='10000000-0000-4000-8000-000000000004';
const other='10000000-0000-4000-8000-000000000005';
const office='10000000-0000-4000-8000-000000000003';
const admin='10000000-0000-4000-8000-000000000001';
const client='20000000-0000-4000-8000-000000000001';
const initial='30000000-0000-4000-8000-000000000001';
const followup='30000000-0000-4000-8000-000000000002';
const privateVisit='30000000-0000-4000-8000-000000000003';
const photoA='40000000-0000-4000-8000-000000000001';
const photoB='40000000-0000-4000-8000-000000000002';
const folderMime='application/vnd.google-apps.folder';
const photo=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFioAAAAASUVORK5CYII=','base64');
const captions=[{id:photoA,caption:'Roof slope',bytes:photo.length,mime:'image/png'},
  {id:photoB,caption:'Meter cabinet',bytes:photo.length,mime:'image/png'}];

function googleMock(interruptName) {
  const item=(id,parent)=>({id,name:id,mimeType:folderMime,parents:parent?[parent]:[],
    driveId:'test-shared-drive',capabilities:{canAddChildren:true}});
  const files=new Map([['sample-root',item('sample-root')],['sample-client',item('sample-client','sample-root')]]);
  let counter=0, interrupted=false;
  const permissions=new Map();
  const fakeFetch=async (input,init={})=>{
    const url=new URL(input);
    const respond=(body,status=200)=>Response.json(body,{status});
    if (url.hostname==='oauth2.googleapis.com') return respond({access_token:'mock-only'});
    assert.equal(new Headers(init.headers).get('Authorization'),'Bearer mock-only');
    const parts=url.pathname.split('/');
    if (parts.at(-1)==='about') return respond({user:{emailAddress:'archive@example.test'}});
    if (parts.at(-1)==='generateIds') return respond({ids:['allocated-'+ ++counter]});
    if (parts.at(-1)==='permissions') return respond({permissions:permissions.get(parts.at(-2)) ?? []});
    if (init.method==='POST') {
      let metadata, content;
      if (typeof init.body==='string') metadata=JSON.parse(init.body);
      else {
        const bytes=Buffer.from(init.body);
        const boundary=new Headers(init.headers).get('Content-Type').split('boundary=')[1];
        const contentStart=bytes.indexOf('\r\n\r\n')+4;
        const metadataEnd=bytes.indexOf('\r\n--'+boundary,contentStart);
        metadata=JSON.parse(bytes.subarray(contentStart,metadataEnd).toString());
        const binaryStart=bytes.indexOf('\r\n\r\n',metadataEnd)+4;
        content=bytes.subarray(binaryStart,bytes.indexOf('\r\n--'+boundary,binaryStart));
      }
      if (files.has(metadata.id)) return respond({},409);
      const saved={...metadata,driveId:'test-shared-drive',capabilities:{canAddChildren:true},
        ...(content?{content,md5Checksum:createHash('md5').update(content).digest('hex')}:{})};
      files.set(saved.id,saved);
      if (!interrupted && metadata.name===interruptName) {
        interrupted=true;
        throw new Error('Connection dropped after Google accepted the upload');
      }
      return respond(saved);
    }
    const q=url.searchParams.get('q');
    if (q) return respond({files:[...files.values()].filter(file=>file.name==='Assessments' &&
      file.parents.includes(q.split("'")[1]))});
    const found=files.get(parts.at(-1));
    return found?respond(found):respond({},404);
  };
  return {files,permissions,drive:new AssessmentDrive({
    root:'sample-root',sharedDrive:'test-shared-drive',expectedEmail:'archive@example.test',
    clientId:'mock-client',clientSecret:'mock-secret',refreshToken:'mock-token',
  },fakeFetch)};
}

test('assigned ISB visits, upload recovery, office access, and idempotent Drive archiving',async t=>{
  const scratch=await mkdtemp(path.join(os.tmpdir(),'s4u-field-'));
  const db=await PGlite.create(path.join(scratch,'postgres'));
  let closed=false;
  const cleanups=[];
  t.after(async()=>{
    for (const cleanup of cleanups) await cleanup();
    if (!closed) await db.close();
    await rm(scratch,{recursive:true,force:true});
  });
  const apply=async name=>db.exec(await readFile(name,'utf8'));
  await apply('demo/auth.sql');
  await apply('demo/field-storage.sql');
  const migrations=await readdir('supabase/migrations');
  for (const name of migrations.sort()) {
    await apply('supabase/migrations/'+name);
    if (name.startsWith('202612080002')) await apply('demo/sample.sql');
  }
  await apply('demo/calendars.sql');
  await db.query("insert into auth.users values ($1,'other@example.test')",[other]);
  await db.query("insert into employees(id,email,name,role) values ($1,'other@example.test','Other Engineer','Engineer')",[other]);
  for (const [visit,kind,person] of [[initial,'Site Assessment',engineer],[followup,'Follow-up Visit',engineer],[privateVisit,'Site Assessment',other]]) {
    await db.query(`insert into visits(id,client_id,kind,engineer,calendar_ids,starts_at,ends_at,address,status)
      values ($1,$2,$3,$4,array[1],'2026-12-11 10:00+08','2026-12-11 11:00+08','Test site','Scheduled')`,[visit,client,kind,person]);
  }
  const as=(id,sql,args=[])=>db.transaction(async tx=>{
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[id]);
    await tx.exec('set local role authenticated');
    return (await tx.query(sql,args)).rows;
  });
  const sqlValue=async (query,args=[]) => (await db.query(query,args)).rows[0].value;
  const list=async id=>(await as(id,'select field_client_assessments($1) as value',[client]))[0].value;
  const prepare=async (id,visit,notes,photos)=>(await as(id,'select field_prepare($1,$2,$3) as value',[visit,notes,JSON.stringify(photos)]))[0].value;
  const finalize=(id,visit,prepared)=>as(id,'select field_finalize($1,$2,$3)',[visit,prepared.id,prepared.revision]);
  const upload=async (id,submission,entry)=>{
    const key=submission+'/'+entry.id;
    await as(id,`insert into storage.objects(bucket_id,name,metadata) values('field-assessments',$1,$2)`,
      [key,JSON.stringify({size:entry.bytes,mimetype:entry.mime})]);
    const folder=path.join(scratch,'objects',submission);
    await mkdir(folder,{recursive:true});
    await writeFile(path.join(folder,entry.id),photo);
  };

  const visits=(await as(engineer,'select field_assignments() as value'))[0].value;
  assert.ok(visits.some(visit=>visit.id===initial && visit.isb==='ISB-1042' && visit.address==='Test site'));
  assert.ok(visits.some(visit=>visit.id===followup));
  assert.ok(!visits.some(visit=>visit.id===privateVisit));
  await assert.rejects(prepare(engineer,privateVisit,'Forbidden',captions),{code:'42501'});
  await assert.rejects(prepare(office,initial,'Office only',captions),{code:'42501'});
  const notes='Measured the roof and checked the meter.\nNorth eave clear.';
  const draft=await prepare(engineer,initial,notes,captions);
  await assert.rejects(upload(other,draft.id,captions[0]),{code:'42501'});
  assert.equal((await list(office)).length,0);

  await upload(engineer,draft.id,captions[0]);
  await assert.rejects(finalize(engineer,initial,draft),/Photo uploads are incomplete/);
  assert.equal((await list(office)).length,0);
  const resumed=await prepare(engineer,initial,notes,captions);
  assert.equal(resumed.id,draft.id);
  assert.deepEqual(resumed.uploaded,[photoA]);
  await assert.rejects(finalize(engineer,initial,draft),/draft changed/);
  await assert.rejects(finalize(other,initial,resumed),{code:'42501'});
  await upload(engineer,resumed.id,captions[1]);
  await finalize(engineer,initial,resumed);
  await finalize(engineer,initial,resumed);
  await assert.rejects(upload(engineer,resumed.id,captions[0]),{code:'42501'});
  assert.equal(await sqlValue("select count(*)::int as value from activity where entity_id=$1 and action='assessment submitted'",[initial]),1);
  const [saved]=await list(office);
  assert.equal(saved.description,notes);
  assert.equal(saved.drive_status,'Pending');
  assert.deepEqual(saved.photos.map(p=>p.caption),captions.map(p=>p.caption));
  const progress=async id=>(await as(id,"select client_progress('ISB-1042') as value"))[0].value;
  assert.ok((await progress(office)).some(item=>item.label==='Assessment completed' && item.note===notes));
  assert.ok(!(await progress(other)).some(item=>item.note===notes));
  const getObjects=id=>as(id,"select name from storage.objects where bucket_id='field-assessments'");
  assert.equal((await getObjects(office)).length,2);
  assert.equal((await getObjects(other)).length,0);
  assert.deepEqual(await list(other),[]);

  const followupDraft=await prepare(engineer,followup,'Follow-up measurements',[captions[0]]);
  assert.notEqual(followupDraft.id,resumed.id);
  await upload(engineer,followupDraft.id,captions[0]);
  await finalize(engineer,followup,followupDraft);
  assert.deepEqual(new Set((await list(office)).map(item=>item.visit_id)),new Set([initial,followup]));

  await db.query("update field_drive_jobs set run_after=now()+interval '1 day' where assessment_id=$1",[followupDraft.id]);
  const queue={
    claim:()=>sqlValue('select field_drive_claim() as value'),
    checkpoint:(job,progress,collection)=>sqlValue('select field_drive_checkpoint($1,$2,$3,$4,$5) as value',
      [job.id,job.lease_token,JSON.stringify(progress),collection?.id ?? null,collection?.create ?? false]),
    finish:(job,state,error)=>sqlValue('select field_drive_finish($1,$2,$3,$4) as value',[job.id,job.lease_token,state,error]),
    photo:(job,entry)=>readFile(path.join(scratch,'objects',job.id,entry.id))
  };
  const {files,permissions,drive}=googleMock('Photo 02.png');
  await archiveAssessment(queue,drive);
  assert.equal((await list(office)).find(row=>row.id===resumed.id).drive_status,'Review');
  assert.equal(files.size,2);
  await db.query('insert into field_drive_folders(client_id,client_folder_id) values($1,$2)',[client,'sample-client']);
  await assert.rejects(as(office,'select field_drive_retry($1)',[resumed.id]),{code:'42501'});
  const retry=id=>as(admin,'select field_drive_retry($1)',[id]);
  await retry(resumed.id);
  permissions.set('sample-client',[{type:'anyone'}]);
  await archiveAssessment(queue,drive);
  assert.equal(files.size,2);
  permissions.delete('sample-client');
  await retry(resumed.id);
  await archiveAssessment(queue,drive);
  assert.equal((await list(office)).find(row=>row.id===resumed.id).drive_status,'Pending');
  const prior=new Map(files);
  assert.equal([...prior.values()].filter(file=>file.name==='Photo 02.png').length,1);
  await db.query('update field_drive_jobs set run_after=now() where assessment_id=$1',[resumed.id]);
  await archiveAssessment(queue,drive);
  const archived=(await list(office)).find(row=>row.id===resumed.id);
  assert.equal(archived.drive_status,'Archived');
  assert.ok([...prior.keys()].every(id=>files.has(id)));
  const collection=[...files.values()].find(file=>file.name==='Assessments');
  assert.deepEqual(collection.parents,['sample-client']);
  assert.deepEqual(files.get(archived.drive_folder).parents,[collection.id]);
  assert.match(files.get(archived.drive_folder).name,/^\d{4}-\d{2}-\d{2} - Site Assessment - /);
  const contents=[...files.values()].filter(file=>file.parents.includes(archived.drive_folder));
  assert.deepEqual(contents.map(file=>file.name),['Photo 01.png','Photo 02.png','Assessment.txt']);
  assert.deepEqual(contents[1].content,photo);
  const manifest=contents[2].content.toString();
  for (const expected of ['ISB-1042',initial,'Nico Dela Cruz','Submitted:',notes,'Roof slope','Meter cabinet']) {
    assert.ok(manifest.includes(expected),expected);
  }
  await db.query('update field_drive_jobs set run_after=now() where assessment_id=$1',[followupDraft.id]);
  await archiveAssessment(queue,drive);
  const archivedFollowup=(await list(office)).find(row=>row.id===followupDraft.id);
  assert.notEqual(archivedFollowup.drive_folder,archived.drive_folder);
  assert.deepEqual(files.get(archivedFollowup.drive_folder).parents,[collection.id]);
  assert.equal([...files.values()].filter(file=>file.name==='Assessments').length,1);

  await t.test('project rollback and field assignments preserve the same Admin account',async()=>{
    const project='20000000-0000-4000-8000-000000000003';
    const workflow=(actor,op,input)=>as(actor,'select project_workflow($1,$2)',[op,{client_id:project,...input}]);
    const assignments=async actor=>(await as(actor,'select field_assignments() as value'))[0].value;
    await assert.rejects(assignments(admin),{code:'42501'});
    await assert.rejects(as(office,'select set_field_engineer($1,true)',[office]),{code:'42501'});
    await as(admin,'select set_field_engineer($1,true)',[admin]);
    assert.equal((await as(admin,'select employee_role_for_user() as role'))[0].role,'Admin');

    const rollback={expected_stage:'Proposal',target_stage:'Site Assessment',note:'Review site measurements'};
    await assert.rejects(workflow(office,'back',{...rollback,target_stage:'Installation'}),/Choose an earlier stage/);
    await workflow(office,'back',rollback);
    const history=(await as(office,"select client_progress('ISB-1036') as value"))[0].value;
    assert.ok(history.some(entry=>entry.stage==='Site Assessment' && entry.note===rollback.note));

    const assignment={engineer:admin,starts_at:'2030-12-17T09:00:00+08:00',ends_at:'2030-12-17T10:00:00+08:00',address:'Test roof'};
    await workflow(office,'assign_assessment',assignment);
    const visit=(await assignments(admin)).find(item=>item.isb==='ISB-1036');
    assert.equal(visit.kind,'Site Assessment');
    assert.equal(visit.address,assignment.address);
    assert.ok(!(await assignments(engineer)).some(item=>item.id===visit.id));
    await assert.rejects(workflow(office,'assign_assessment',assignment),/assignment changed/);
    const revision=()=>sqlValue('select revision as value from visits where id=$1',[visit.id]);
    await workflow(office,'assign_assessment',{...assignment,engineer,expected_revision:await revision()});
    assert.ok((await assignments(engineer)).some(item=>item.id===visit.id));
    assert.ok(!(await assignments(admin)).some(item=>item.id===visit.id));
    await workflow(office,'assign_assessment',{...assignment,expected_revision:await revision()});

    await workflow(office,'back',{expected_stage:'Site Assessment',target_stage:'Inquiry'});
    assert.ok((await assignments(admin)).some(item=>item.id===visit.id));
    const prepared=await prepare(admin,visit.id,'Assessment from the Admin account',[captions[0]]);
    await upload(admin,prepared.id,captions[0]);
    await finalize(admin,visit.id,prepared);
    assert.ok((await assignments(admin)).find(item=>item.id===visit.id).submitted_at);
    assert.equal(await sqlValue('select count(*)::int as value from integration_jobs where resource_id=$1',[visit.id]),0);

    for (const stage of ['Inquiry','Site Assessment','Proposal']) {
      await workflow(office,'advance',{expected_stage:stage});
    }
    await workflow(office,'choice',{requested:true});
    for (const stage of ['Contract Signing','Installation','System Turnover']) {
      await workflow(office,'advance',{expected_stage:stage});
    }
    const netMetering=(op,input)=>as(office,'select net_metering_write($1,$2)',[op,{client_id:project,...input}]);
    await netMetering('utility_activated',{});
    await netMetering('final_turnover',{notified:true,documents_handed_over:true,credits_explained:true});
    const finished=()=>sqlValue('select final_turnover_at as value from net_metering_applications where client_id=$1',[project]);
    const originalTurnover=await finished();
    await workflow(office,'back',{expected_stage:'Project Complete',target_stage:'Installation'});
    assert.equal(await sqlValue('select phase as value from net_metering_applications where client_id=$1',[project]),2);
    for (const stage of ['Installation','System Turnover','Net Metering']) {
      await workflow(office,'advance',{expected_stage:stage});
    }
    assert.equal(await sqlValue('select stage as value from clients where id=$1',[project]),'Project Complete');
    assert.deepEqual(await finished(),originalTurnover);
  });

  await db.close();
  closed=true;
  if (process.env.CRM_FIELD_BROWSER) await checkOfficeBrowser(cleanups,scratch,resumed.id,notes);
});

async function checkOfficeBrowser(cleanups,scratch,submission,notes) {
  const {chromium}=await import('@playwright/test');
  const listener=net.createServer().listen(0,'127.0.0.1');
  await once(listener,'listening');
  const {port}=listener.address();
  await new Promise(resolve=>listener.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(port)],{
    env:{...process.env,CRM_MODE:'demo',CRM_DEMO_DIR:scratch,NEXT_TELEMETRY_DISABLED:'1'},stdio:['ignore','pipe','pipe']
  });
  let log='';
  for (const output of [server.stdout,server.stderr]) output.on('data',chunk=>log+=chunk.toString());
  cleanups.unshift(async()=>{if (server.exitCode===null && server.signalCode===null) {const exited=once(server,'exit');server.kill();await exited;}});
  for (let attempt=0;attempt<90;attempt++) {
    if (await fetch(origin+'/api/health').then(r=>r.ok).catch(()=>false)) break;
    if (attempt===89 || server.exitCode!==null) throw new Error('Build the CRM before running the browser check.\n'+log);
    await delay(150);
  }
  const browser=await chromium.launch({executablePath:process.env.CRM_FIELD_BROWSER,headless:true});
  cleanups.unshift(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(origin);
  await page.getByLabel('Email address').fill('dispatch@example.test');
  await page.getByLabel('Password',{exact:true}).fill('Solana4U-Demo!');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByRole('button',{name:'Clients',exact:true}).first().click();
  await page.getByRole('button',{name:/Elena Ramos/}).first().click();
  await page.getByRole('button',{name:'Assessments',exact:true}).click();
  const measurements=page.getByText(notes.replace('\n',' '),{exact:true});
  await measurements.waitFor();
  assert.equal(await page.getByText('Archived to Drive',{exact:true}).count(),2);
  const assessment=measurements.locator('..');
  assert.ok(await assessment.getByRole('img',{name:'Roof slope'}).evaluate(img=>img.decode().then(()=>img.naturalWidth>0)));
  assert.ok(await assessment.getByRole('img',{name:'Meter cabinet'}).evaluate(img=>img.decode().then(()=>img.naturalWidth>0)));
  for (const id of [photoA,photoB]) {
    const url=origin+'/api/field-assessments/'+submission+'/photos/'+id;
    assert.equal((await fetch(url)).status,401);
    const response=await page.request.get(url+'?download');
    assert.equal(response.status(),200);
    assert.deepEqual(await response.body(),photo);
    assert.match(response.headers()['content-disposition'],/^attachment/);
  }
  await page.getByRole('button',{name:'Files',exact:true}).click();
  const photoFiles=page.getByRole('list',{name:'Assessment photos',exact:true});
  const photoLink=page.getByRole('link',{name:'Download Site Assessment photo 1',exact:true});
  const photoFile=photoFiles.getByRole('listitem').filter({has:photoLink});
  await photoFile.getByText('Archived to Drive',{exact:true}).waitFor();
  const download=await photoLink.getAttribute('href');
  assert.equal(download,'/api/field-assessments/'+submission+'/photos/'+photoA+'?download');
  await page.getByRole('button',{name:'Activity',exact:true}).click();
  await page.getByText('Visit assessment submitted',{exact:true}).first().waitFor();
}
