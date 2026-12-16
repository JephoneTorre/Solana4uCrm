import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';

const sales='10000000-0000-4000-8000-000000000002';
const engineer='10000000-0000-4000-8000-000000000004';
const legacy='20000000-0000-4000-8000-000000000001';
const standard='20000000-0000-4000-8000-000000000002';

test('project workflow upgrades existing board cards and prevents bypassing the two project paths',async()=>{
  const db=await PGlite.create();
  try {
    const migration=async file=>db.transaction(async tx=>tx.exec(await readFile(file,'utf8')));
    for (const file of ['demo/auth.sql','supabase/migrations/202612080001_crm.sql','supabase/migrations/202612080002_operations.sql',
      'supabase/migrations/202612080005_client_stage.sql','demo/sample.sql','supabase/migrations/202612160024_net_metering.sql']) await migration(file);
    const rpc=(actor,functionName,...args)=>db.transaction(async tx=>{
      await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[actor]);
      await tx.exec('set local role authenticated');
      const placeholders=args.map((_,index)=>`$${index+1}`).join(',');
      return (await tx.query(`select public.${functionName}(${placeholders}) as result`,args)).rows[0].result;
    });
    const board=(id=legacy)=>rpc(sales,'net_metering_board',id);
    const net=(op,input={})=>rpc(sales,'net_metering_write',op,{client_id:legacy,...input});
    const project=(op,input,actor=sales)=>rpc(actor,'project_workflow',op,{client_id:standard,...input});
    await net('create');
    await net('requirement',{phase:1,label:'Electric bill',status:'Requested'});
    await net('remind',{phase:1,assignee:sales,due_date:'2030-12-17'});
    await net('advance',{phase:1});
    await net('advance',{phase:2});
    const [before]=await board();

    await migration('supabase/migrations/202612160025_project_stages.sql');
    await migration('supabase/migrations/202612160026_project_workflow.sql');
    const [after]=await board();
    assert.equal(after.phase,before.phase);
    assert.deepEqual(after.requirements,before.requirements);
    assert.deepEqual(after.reminders,before.reminders);
    const saved=(await db.query('select stage,net_metering_requested from public.clients where id=$1',[legacy])).rows[0];
    assert.deepEqual(saved,{stage:'System Turnover',net_metering_requested:true});
    await assert.rejects(net('advance',{phase:3}),/Project progress/);
    await assert.rejects(net('move',{status:'Done'}),/final net metering turnover/);
    await assert.rejects(net('utility_activated'),/Complete system turnover/);
    await assert.rejects(project('choice',{requested:false},engineer),{code:'42501'});
    await assert.rejects(project('choice',{requested:false}),/at contract signing/);

    for (const stage of ['Site Assessment','Proposal']) await project('advance',{expected_stage:stage});
    await assert.rejects(project('advance',{expected_stage:'Contract Signing'}),/Choose whether/);
    await project('choice',{requested:true});
    assert.equal((await board(standard)).length,1);
    await project('choice',{requested:false});
    for (const stage of ['Contract Signing','Installation','System Turnover']) await project('advance',{expected_stage:stage});
    assert.deepEqual(await board(standard),[]);
    assert.equal((await db.query('select stage from public.clients where id=$1',[standard])).rows[0].stage,'Project Complete');
  } finally {await db.close();}
});
