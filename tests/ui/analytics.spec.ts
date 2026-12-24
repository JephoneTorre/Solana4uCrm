import {expect,test} from '@playwright/test';
import {demoPassword,emptyDraft,manilaDay} from '../../lib/model';

test('analytics filters and counts a client once across inquiries and Teamup appointments',async ({page},info)=>{
  const login=await page.request.post('/api/auth/login',{data:{email:'intake@example.test',password:demoPassword}});
  expect(login.ok()).toBeTruthy();
  const sample=info.project.name==='phone'?'Phone':'Desktop';
  const name='Analytics '+sample+' Client';
  const location='Analytics '+sample+' Location';
  const isb=sample==='Phone'?'ISB-53802':'ISB-53801';
  const date=manilaDay();
  const inquiry={op:'inquiry',source:'Phone',raw_text:'',draft:{...emptyDraft,name,address:location},isb,approved:true};
  const created=await page.request.post('/api/write',{data:{...inquiry,create_client:true,matched_client:null}});
  expect(created.status()).toBe(201);
  const snapshot=await (await page.request.get('/api/snapshot')).json();
  const client=snapshot.data.clients.find((client:{isb:string})=>client.isb===isb);
  expect(client).toBeTruthy();
  const linked=await page.request.post('/api/write',{data:{...inquiry,draft:{...inquiry.draft,name:name+' Follow-up'},create_client:false,matched_client:client.id}});
  expect(linked.status()).toBe(201);
  for (const calendar_id of ['general','technical']) {
    const event=await page.request.post('/api/calendars/event',{data:{op:'save',calendar_id,client_id:client.id,
      details:{title:`${isb}_${name}`,start_dt:date,end_dt:date,all_day:true,location,who:'',notes:'',subcalendar_ids:[1]}}});
    expect(event.ok()).toBeTruthy();
  }
  const quote=await page.request.post('/api/write',{data:{op:'proposal',client_id:client.id,title:'Analytics quotation',status:'Sent',amount:300000,notes:''}});
  expect(quote.status()).toBe(201);

  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Dashboard',exact:true})).toBeVisible();
  if (sample==='Phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Analytics',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Analytics',exact:true})).toBeVisible();
  await page.getByLabel('Location',{exact:true}).fill(location);
  const totals=page.getByRole('region',{name:'Selected date range'});
  await expect(totals.getByText('New inquiries',{exact:true}).locator('+ dd')).toHaveText('2');
  await expect(totals.getByText('Projects from inquiries',{exact:true}).locator('+ dd > span')).toHaveText('1');
  await expect(totals.getByText('Quotations marked sent',{exact:true}).locator('+ dd')).toHaveText('1');
  await expect(page.getByRole('region',{name:'New inquiries graph'}).getByRole('listitem').last().getByText(/, 2$/)).toBeAttached();
  await page.getByRole('combobox',{name:'Metric',exact:true}).selectOption('quotationsSent');
  const quoteGraph=page.getByRole('region',{name:'Quotations marked sent graph'});
  await expect(quoteGraph.getByRole('listitem').last().getByText(/, 1$/)).toBeAttached();
  await expect(page.getByText('2 appointments across 1 unique client ID.')).toBeVisible();
  const workload=page.getByRole('table',{name:'Work by team'});
  await expect(workload.getByRole('row',{name:/Unassigned/}).getByRole('cell').first()).toHaveText('1');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);

  await page.getByRole('combobox',{name:'Team',exact:true}).selectOption('Installation');
  await expect(totals.getByText('New inquiries',{exact:true}).locator('+ dd')).toHaveText('0');
  await expect(quoteGraph.getByRole('listitem').last().getByText(/, 0$/)).toBeAttached();
  await expect(workload.getByRole('row',{name:/Unassigned/})).toHaveCount(0);

  const anonymous=await page.context().browser()!.newContext({baseURL:page.url()});
  try {
    expect((await anonymous.request.get('/api/analytics')).status()).toBe(401);
    expect((await anonymous.request.post('/api/auth/login',{data:{email:'engineer@example.test',password:demoPassword}})).ok()).toBeTruthy();
    expect((await anonymous.request.get('/api/analytics')).status()).toBe(403);
  } finally {await anonymous.close();}
});
