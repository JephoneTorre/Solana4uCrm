import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {clientBrowserPhone,descriptionPhoneLinks} from '../lib/model.ts';

test('browser calling accepts full Philippine numbers saved on CRM clients',()=>{
  assert.equal(clientBrowserPhone('0917 000 1042'),'+639170001042');
  assert.equal(clientBrowserPhone('+63 (917) 000-1042'),'+639170001042');
  assert.equal(clientBrowserPhone('(033) 335-1234'),'+63333351234');
  for (const contact of ['client@example.test','123','0900 111 222','+1 202 555 0100','0917 000 1042 / 0918 000 1043']) {
    assert.equal(clientBrowserPhone(contact),undefined);
  }
});

test('calendar descriptions link phone numbers without linking ISBs, dates or coordinates',()=>{
  const notes='ISB-09170001042\nAppointment 02-15-2026 at 10.716998, 122.563947\nMobile: 0917 000-1042 or +63 (917) 000-1042\nOffice: (033) 335-1234\nText: 63918\u00a0000–1043';
  assert.deepEqual(descriptionPhoneLinks(notes),[
    {label:'0917 000-1042',href:'tel:+639170001042'},
    {label:'(033) 335-1234',href:'tel:+63333351234'},
    {label:'63918 000-1043',href:'tel:+639180001043'}
  ]);
  assert.deepEqual(descriptionPhoneLinks('Contact no.: 919 000 1044'),[
    {label:'919 000 1044',href:'tel:+639190001044'}
  ]);
  assert.deepEqual(descriptionPhoneLinks('ISB_09170001042 · ISB-09170001043 · 12/15/2026 · 122.563947'),[]);
});

test('only the issuing employee and one provider call can redeem an unexpired call intent',async t=>{
  const db=await PGlite.create();
  t.after(()=>db.close());
  for (const path of ['demo/auth.sql','supabase/migrations/202612080001_crm.sql','demo/sample.sql',
    'supabase/migrations/202612120018_browser_voice.sql']) await db.exec(await readFile(path,'utf8'));
  const employee='10000000-0000-4000-8000-000000000002';
  const other='10000000-0000-4000-8000-000000000003';
  const phone='+639170001042';
  const value=async (tx,sql,args=[])=>(await tx.query(sql,args)).rows[0]?.value;
  const issueSql='select issue_browser_call($1,$2) as value';
  const claimSql='select claim_browser_call($1,$2,$3) as value';
  const call=(intent,actor,sid)=>value(db,claimSql,[intent,actor,sid]);
  const asStaff=sql=>db.transaction(async tx=>{
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[employee]);
    await tx.exec('set local role authenticated');
    return value(tx,sql,sql===issueSql?[employee,phone]:[]);
  });

  await assert.rejects(asStaff(issueSql),{code:'42501'});
  await assert.rejects(asStaff('select destination as value from browser_call_intents'),{code:'42501'});
  const intent=await value(db,issueSql,[employee,phone]);
  assert.equal(await call(intent,other,'wrong-employee'),null);
  assert.equal(await call(intent,employee,'call-one'),phone);
  assert.equal(await call(intent,employee,'call-one'),phone);
  assert.equal(await call(intent,employee,'call-two'),null);

  const expires=await value(db,issueSql,[employee,phone]);
  await db.query('update browser_call_intents set expires_at=now() where id=$1',[expires]);
  assert.equal(await call(expires,employee,'call-three'),null);
  const revoked=await value(db,issueSql,[employee,phone]);
  await db.query('update employees set active=false where id=$1',[employee]);
  assert.equal(await call(revoked,employee,'call-four'),null);
});
