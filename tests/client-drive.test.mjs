import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';

const intake='10000000-0000-4000-8000-000000000002';
const engineer='10000000-0000-4000-8000-000000000004';

test('the client Drive queue waits for a verified folder and archives finalized files once',async t=>{
  const db=await PGlite.create();
  t.after(()=>db.close());
  const apply=async path=>db.exec(await readFile(path,'utf8'));
  await apply('demo/auth.sql');
  await apply('demo/field-storage.sql');
  const backfill='202612120019_backfill_client_drive.sql';
  for (const migration of (await readdir('supabase/migrations')).sort()) {
    if (migration===backfill) continue;
    await apply('supabase/migrations/'+migration);
    if (migration.startsWith('202612080002')) await apply('demo/sample.sql');
  }
  const value=async (db,sql,args=[])=>(await db.query(sql,args)).rows[0]?.value;
  const as=(employee,sql,args=[])=>db.transaction(async tx=>{
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[employee]);
    await tx.exec('set local role authenticated');
    return value(tx,sql,args);
  });
  const inquiry={source:'Messenger',raw_text:'Demo attachment',isb:'ISB-99001',approved:true,create_client:true,
    draft:{name:'Drive test',contact:'',address:'',interest:'',notes:'',proposed_visit:'',uncertain:[]}};
  const unlinked=await as(intake,"select crm_write('inquiry',$1) as value",[{...inquiry,isb:''}]);
  const file=await as(intake,"select prepare_inquiry_file($1,'estimate.pdf',7) as value",[unlinked]);
  await db.query('update files set available=true where id=$1',[file]);
  const claim=()=>value(db,'select client_drive_claim() as value');
  assert.equal(await claim(),null);
  await as(intake,"select crm_write('inquiry',$1) as value",[{...inquiry,id:unlinked}]);

  const folder=await claim();
  assert.equal(folder.isb,inquiry.isb);
  assert.equal(folder.file_id,null);
  assert.equal(await claim(),null);
  assert.equal(await as(engineer,'select client_drive_status($1) as value',[folder.client_id]),null);
  await assert.rejects(as(intake,'select client_drive_claim() as value'),{code:'42501'});

  const reserve=(job,id)=>value(db,'select client_drive_reserve($1,$2,$3) as value',[job.id,job.lease_token,id]);
  const finish=(job,mapped)=>value(db,"select client_drive_finish($1,$2,'Archived',null,$3) as value",[job.id,job.lease_token,mapped]);
  assert.equal(await reserve(folder,'drive-folder'),true);
  await db.query("update client_drive_jobs set lease_until=now()-interval '1 second' where id=$1",[folder.id]);
  const resumed=await claim();
  assert.equal(resumed.drive_id,'drive-folder');
  assert.equal(await finish(folder,'drive-folder'),false);
  assert.equal(await finish(resumed,'drive-folder'),true);

  const upload=await claim();
  assert.equal(upload.file_id,file);
  assert.equal(upload.file.name,'estimate.pdf');
  assert.equal(upload.folder_id,'drive-folder');
  assert.equal(await reserve(upload,'drive-file'),true);
  assert.equal(await finish(upload,upload.folder_id),true);
  await db.query('update files set available=true where id=$1',[file]);
  assert.equal(await claim(),null);
  const status=await as(intake,'select client_drive_status($1) as value',[folder.client_id]);
  assert.deepEqual(status,{state:'Archived',folder:'drive-folder',pending:0,review:0,error:null});

  const oldClient='20000000-0000-4000-8000-000000000001';
  await db.exec('alter table files disable trigger client_drive_on_upload');
  const oldFile=await value(db,`insert into files(client_id,uploader,name,object_key,size_bytes,available)
    values($1,$2,'before-drive.pdf','old-file',7,true) returning id as value`,[oldClient,intake]);
  await db.exec('alter table files enable trigger client_drive_on_upload');
  for (let repeat=0;repeat<2;repeat++) await apply('supabase/migrations/'+backfill);
  const folders=await value(db,'select count(*)::int as value from client_drive_jobs where file_id is null');
  assert.equal(folders,await value(db,'select count(*)::int as value from clients'));
  assert.equal(await value(db,'select state as value from client_drive_jobs where file_id=$1',[oldFile]),'Pending');
  assert.equal(await value(db,'select state as value from client_drive_jobs where file_id=$1',[file]),'Archived');
});
