import {expect,test} from '@playwright/test';
import {demoPassword} from '../../lib/model';

test('project progress runs from inquiry through net metering turnover',async({page},info)=>{
  const phone = info.project.name==='phone';
  const name = phone ? 'Mateo Lim' : 'Amihan Family Farm';
  const client = phone ? '20000000-0000-4000-8000-000000000005' : '20000000-0000-4000-8000-000000000004';
  const navigate = async (screen:string)=>{
    if (phone) await page.getByRole('button',{name:'Open navigation'}).click();
    await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:screen,exact:true}).click();
  };

  await page.goto('/');
  await page.getByLabel('Email address').fill('intake@example.test');
  await page.getByLabel('Password',{exact:true}).fill(demoPassword);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Dashboard',exact:true})).toBeVisible({timeout:15000});
  expect((await page.request.post('/api/write',{data:{op:'client_stage',id:client,stage:'Inquiry'}})).ok()).toBe(true);
  await page.reload();
  await navigate('Clients');
  const clients = page.getByRole('list',{name:'Client records'});
  await clients.getByRole('button',{name,exact:true}).click();
  await page.getByRole('button',{name:'Start site assessment',exact:true}).click();
  await page.getByRole('button',{name:'Start site assessment',exact:true}).click();
  await page.getByRole('button',{name:'Start quotation and follow-up',exact:true}).click();
  await page.getByRole('button',{name:'Start quotation and follow-up',exact:true}).click();
  await page.getByRole('button',{name:'Open quotations'}).click();
  await expect(page.getByLabel('Client name')).toHaveValue(name);
  await page.getByLabel('Package name').fill('Grid-tied package');
  await page.getByLabel('Package price (PHP)').fill('175000');
  await page.getByRole('button',{name:'Generate quotation'}).click();
  await page.getByRole('button',{name:'Save to client record'}).click();
  await expect(page.getByText('Quotation saved to the client record.')).toBeVisible();
  await navigate('Clients');
  await clients.getByRole('button',{name,exact:true}).click();
  await page.getByRole('button',{name:'Move to contract signing',exact:true}).click();
  await page.getByRole('button',{name:'Move to contract signing',exact:true}).click();
  await page.getByRole('button',{name:'Record net metering choice'}).click();
  await page.getByRole('combobox',{name:'Does the client want net metering?'}).selectOption('yes');
  await page.getByRole('button',{name:'Save choice'}).click();
  await page.getByRole('button',{name:'Open Net Metering card'}).click();
  const board = page.getByRole('region',{name:'Net metering whiteboard'});
  const application = page.getByRole('dialog',{name:`${name} · Net metering`});
  const signing = application.getByRole('listitem').filter({has:page.getByRole('heading',{name:'Contract signing'})});
  await signing.getByRole('button',{name:'Add requirement'}).click();
  await application.getByLabel('Requirement name').fill('Recent electric bill');
  await application.getByLabel('Collection status').selectOption('Requested');
  await application.getByRole('button',{name:'Save requirement'}).click();
  await signing.getByRole('button',{name:'Assign reminder'}).click();
  await application.getByRole('combobox',{name:'Assignee'}).selectOption({label:'Paolo Santos · Sales/Intake'});
  await application.getByRole('button',{name:'Assign reminder',exact:true}).click();
  await expect(signing.getByText('1 reminder assigned')).toBeVisible();
  await application.getByRole('button',{name:'Open project progress'}).click();
  await page.getByRole('button',{name:'Start installation',exact:true}).click();
  await expect(page.getByText('1 outstanding requirement will carry over.')).toBeVisible();
  await page.getByRole('button',{name:'Start installation',exact:true}).click();
  await expect(page.locator('[aria-current="step"]')).toContainText('Installation');
  await page.getByRole('button',{name:'Open Net Metering card'}).click();
  await expect(application.getByText('1 outstanding from earlier phases. Review them with the current team.')).toBeVisible();

  await signing.getByRole('button',{name:'Recent electric bill'}).click();
  await application.getByLabel('Collection status').selectOption('Received');
  await application.getByLabel(/Or upload a client file/).setInputFiles({name:'electric-bill.txt',mimeType:'text/plain',buffer:Buffer.from('Demo document')});
  await application.getByRole('button',{name:'Save requirement'}).click();
  const attachment = signing.getByRole('link',{name:'electric-bill.txt'});
  await expect(attachment).toBeVisible();
  const download = await page.request.get((await attachment.getAttribute('href'))!);
  expect(await download.text()).toBe('Demo document');
  await expect(application.getByText(/outstanding from earlier phases/)).toHaveCount(0);
  await application.getByRole('button',{name:'Open project progress'}).click();
  await page.getByRole('button',{name:'Record installation complete',exact:true}).click();
  await page.getByRole('button',{name:'Record installation complete',exact:true}).click();
  await expect(page.locator('[aria-current="step"]')).toContainText('System Turnover');
  await page.getByRole('button',{name:'Record system turnover',exact:true}).click();
  await page.getByRole('button',{name:'Record system turnover',exact:true}).click();
  await expect(page.locator('[aria-current="step"]')).toContainText('Net Metering');
  await page.getByRole('button',{name:'Open Net Metering card'}).click();

  await application.getByRole('button',{name:'Move application'}).click();
  await application.getByRole('combobox',{name:'Whiteboard status'}).selectOption('Pending');
  await application.getByLabel('What is holding up the application?').fill('Awaiting utility review');
  await application.getByRole('button',{name:'Save status'}).click();
  await application.getByRole('button',{name:'Close dialog'}).click();
  await expect(board.getByRole('region',{name:'Pending'}).getByRole('button',{name:new RegExp(name)})).toContainText('Awaiting utility review');

  await navigate('My Tasks');
  await expect(page.getByRole('button',{name:'Net metering · Contract signing · Collect: Recent electric bill'}).last()).toBeVisible();
  await navigate('Net Metering');
  await board.getByRole('region',{name:'Pending'}).getByRole('button',{name:new RegExp(name)}).click();
  expect((await page.request.post('/api/net-metering',{data:{op:'final_turnover',client_id:client,
    notified:true,documents_handed_over:true,credits_explained:true}})).status()).toBe(409);
  await application.getByRole('button',{name:'Record utility activation'}).click();
  await application.getByRole('checkbox',{name:'The utility confirmed net metering activation.'}).check();
  await application.getByRole('button',{name:'Confirm activation'}).click();
  await application.getByRole('button',{name:'Record final net metering turnover',exact:true}).click();
  await application.getByRole('checkbox',{name:'Client notified'}).check();
  await application.getByRole('checkbox',{name:'Final documents handed over'}).check();
  await application.getByRole('checkbox',{name:'Export credits explained'}).check();
  await application.getByRole('button',{name:'Complete final turnover'}).click();
  await expect(application.getByText(/Final Net Metering Turnover recorded/)).toBeVisible();
  await application.getByRole('button',{name:'Close dialog'}).click();
  await board.getByRole('region',{name:'Done'}).getByRole('button',{name:new RegExp(name)}).click();
  await application.getByRole('button',{name:'Open project progress'}).click();
  await expect(page.locator('[aria-current="step"]')).toContainText('Project Complete');
});

test('a standard project completes at system turnover without opening a net metering card',async({page},info)=>{
  test.skip(info.project.name==='phone','The complete standard path is covered on desktop.');
  const client='20000000-0000-4000-8000-000000000003';
  await page.goto('/');
  await page.getByLabel('Email address').fill('intake@example.test');
  await page.getByLabel('Password',{exact:true}).fill(demoPassword);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Clients',exact:true}).click();
  await page.getByRole('list',{name:'Client records'}).getByRole('button',{name:'Bayview Café',exact:true}).click();
  await page.getByRole('button',{name:'Move to contract signing',exact:true}).click();
  await page.getByRole('button',{name:'Move to contract signing',exact:true}).click();
  await page.getByRole('button',{name:'Record net metering choice'}).click();
  await page.getByRole('combobox',{name:'Does the client want net metering?'}).selectOption('no');
  await page.getByRole('button',{name:'Save choice'}).click();
  for(const name of ['Start installation','Record installation complete','Record system turnover']) {
    await page.getByRole('button',{name,exact:true}).click();
    await page.getByRole('button',{name,exact:true}).click();
  }
  await expect(page.locator('[aria-current="step"]')).toContainText('Project Complete');
  expect(await (await page.request.get('/api/net-metering?client_id='+client)).json()).toEqual([]);
});
