import {test} from 'node:test';
import assert from 'node:assert/strict';
import {FacebookHistoryError,readFacebookHistoryBatch} from '../lib/facebook-history.ts';

const account={accountId:'123',accessToken:'test-token'};
const participant={id:'456',name:'Sample Customer',email:'omit@example.test'};
const when='2026-12-10T09:00:00+0000';
const message=(id,from,text)=>({id,from:{id:from},created_time:when,message:text});
const list=(data,paging)=>({data,paging});
const more=after=>({next:'https://graph.facebook.com/v27.0/next?after='+after,cursors:{after}});

test('Facebook history uses the live message keys and follows both pagination levels',async()=>{
  const queries=[];
  const fixtures=[
    list([{
      id:'t_first',participants:list([{id:account.accountId},participant]),
      messages:list([message('mid.in',participant.id,'Hello'),message('mid.out',account.accountId,'Thanks'),
        {...message('mid.media',participant.id,''),attachments:list([{id:'attachment'}])},
        message('mid.unknown','789','Ignored participant')],more('older'))
    }],more('more-threads')),
    list([message('mid.older',participant.id,'Earlier message')]),
    list([{id:'t_next',participants:list([{id:account.accountId},participant]),
      messages:list([message('mid.next',participant.id,'Next thread')])}])
  ];
  const fetcher=async(url,init)=>{
    queries.push(url);
    assert.equal(url.hostname,'graph.facebook.com');
    assert.equal(url.searchParams.has('access_token'),false);
    assert.equal(init.headers.Authorization,'Bearer test-token');
    return Response.json(fixtures.shift());
  };
  const first=await readFacebookHistoryBatch(account,null,'v27.0',fetcher);
  assert.deepEqual(first.deliveries.map(row=>[row.provider_id,row.outgoing,row.has_attachment]),[
    ['mid.in',false,false],['mid.out',true,false],['mid.media',false,true]
  ]);
  assert.equal(first.deliveries[0].contact_id,participant.id);
  assert.equal(first.deliveries[0].contact_name,participant.name);
  assert.equal(JSON.stringify(first).includes(participant.email),false);
  const older=await readFacebookHistoryBatch(account,first.next,'v27.0',fetcher);
  assert.deepEqual(older.deliveries.map(row=>row.provider_id),['mid.older']);
  assert.equal(queries[1].pathname,'/v27.0/t_first/messages');
  assert.equal(queries[1].searchParams.get('after'),'older');
  const last=await readFacebookHistoryBatch(account,older.next,'v27.0',fetcher);
  assert.equal(last.next,null);
  assert.equal(queries[2].searchParams.get('after'),'more-threads');
});

test('Facebook history refuses unsupported pagination and reports Meta throttling',async()=>{
  await assert.rejects(readFacebookHistoryBatch(account,null,'v27.0',async()=>Response.json(list([],{next:'https://example.test/'}))),
    /unusable history cursor/);
  await assert.rejects(readFacebookHistoryBatch(account,null,'v27.0',async()=>Response.json({error:{code:613}},{status:400})),
    error=>error instanceof FacebookHistoryError && error.status===429 && error.retryAfter===30);
});

test('Facebook history distinguishes Meta access restrictions from an expired token',async()=>{
  const reply=error=>async()=>Response.json({error},{status:400});
  await assert.rejects(readFacebookHistoryBatch(account,null,'v27.0',reply({
    code:200,error_subcode:5258005,message:'API access blocked.'
  })),error=>error instanceof FacebookHistoryError && error.status===403 && error.retryAfter===0 &&
    error.message.includes('Meta blocked API access'));
  await assert.rejects(readFacebookHistoryBatch(account,null,'v27.0',reply({
    code:190,message:"Any of the pages_messaging permission(s) must be granted before impersonating a user's page."
  })),error=>error instanceof FacebookHistoryError && error.status===403 &&
    error.message.includes('denied Page access'));
  await assert.rejects(readFacebookHistoryBatch(account,null,'v27.0',reply({
    code:190,error_subcode:463,message:'Session has expired.'
  })),error=>error instanceof FacebookHistoryError && error.status===409 &&
    error.message.includes('expired or invalid Facebook Page token'));
});
