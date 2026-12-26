import {expect,test,type Page} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {demoPassword,manilaDay} from '../../lib/model';

async function login(page:Page,email='intake@example.test') {
  await page.goto('/');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password',{exact:true}).fill(demoPassword);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Dashboard',exact:true})).toBeVisible({timeout:15000});
}

test('the sidebar and calendar selections are remembered',async ({page},info)=>{
  await login(page,'dispatch@example.test');
  const phone=info.project.name==='phone';
  const nav=page.getByRole('navigation',{name:'Workspace',exact:true});
  const navigate=async (name:string)=>{
    if (phone) await page.getByRole('button',{name:'Open navigation'}).click();
    await nav.getByRole('button',{name,exact:true}).click();
  };
  if (phone) await page.getByRole('button',{name:'Open navigation'}).click();
  const dashboard=nav.getByRole('group',{name:'Overview'}).getByRole('button',{name:'Dashboard',exact:true});
  await expect(dashboard).toHaveAttribute('aria-current','page');
  await expect(nav.getByRole('group',{name:'Sales & Intake'}).getByRole('button',{name:'Clients',exact:true})).toBeVisible();
  await expect(nav.getByRole('group',{name:'Operations'}).getByRole('button',{name:'Calendars',exact:true})).toBeVisible();
  await expect(nav.getByRole('group',{name:'Administration'})).toHaveCount(0);
  if (phone) await dashboard.click();
  if (!phone) {
    const sidebar=page.locator('.sidebar');
    const expanded=await sidebar.evaluate(element=>element.getBoundingClientRect().width);
    await page.getByRole('button',{name:'Collapse sidebar'}).click();
    await expect(page.getByRole('button',{name:'Expand sidebar'})).toHaveAttribute('aria-expanded','false');
    expect(await sidebar.evaluate(element=>element.getBoundingClientRect().width)).toBeLessThan(expanded);
  }
  await navigate('Calendars');
  const picker=page.locator('.calendar-picker summary');
  await picker.click();
  await page.getByRole('button',{name:'S4U RESIDENTIAL View and edit'}).click();
  await expect(picker).toHaveText('S4U RESIDENTIAL');
  await page.getByRole('checkbox',{name:'Office',exact:true}).uncheck();
  await navigate('Dashboard');
  await navigate('Calendars');
  await expect(picker).toHaveText('S4U RESIDENTIAL');
  await expect(page.getByRole('checkbox',{name:'Office',exact:true})).not.toBeChecked();
  await page.reload();
  await expect(page.getByRole('heading',{name:'Dashboard',exact:true})).toBeVisible();
  if (!phone) await expect(page.getByRole('button',{name:'Expand sidebar'})).toBeVisible();
  await navigate('Calendars');
  await expect(picker).toHaveText('S4U RESIDENTIAL');
  await expect(page.getByRole('checkbox',{name:'Office',exact:true})).not.toBeChecked();
  if (!phone) {
    await page.getByRole('button',{name:'Expand sidebar'}).click();
    await expect(page.getByRole('button',{name:'Collapse sidebar'})).toHaveAttribute('aria-expanded','true');
  }
});

test('calendar events show a preview on hover without opening the details dialog',async ({page},info)=>{
  test.skip(info.project.name==='phone','Mouse hover is a desktop interaction.');
  await login(page);
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Calendars',exact:true}).click();
  await page.getByLabel('Calendar date').fill(manilaDay(new Date(Date.now()+86400000)));
  const card=page.getByRole('tooltip');
  for (const view of ['Week','Month','Agenda']) {
    await page.getByRole('button',{name:view,exact:true}).click();
    const event=page.getByRole('button',{name:/Office planning/});
    await event.hover();
    await expect(card).toBeVisible();
    await expect(card).toContainText('Office planning');
    await expect(card).toContainText('S4U GENERAL');
    await expect(card).toContainText('9:00 AM');
    await expect(card).toContainText('Iloilo City');
    await expect(card).toContainText('Sample event');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(event).toHaveAttribute('aria-describedby',await card.getAttribute('id') ?? '');
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
  }
  await page.getByRole('button',{name:/Office planning/}).click();
  await expect(page.getByRole('dialog',{name:'Office planning'})).toBeVisible();
});

test('sub-calendar filters and events use the same Teamup colors',async ({page},info)=>{
  await login(page,'dispatch@example.test');
  const day=manilaDay(new Date(Date.now()+86400000));
  const title='Multi-color event '+info.project.name;
  const created=await page.request.post('/api/calendars/event',{data:{op:'save',calendar_id:'general',
    details:{title,start_dt:day,end_dt:day,all_day:true,location:'',who:'',notes:'',subcalendar_ids:[1,2]}}});
  expect(created.ok()).toBeTruthy();
  if (info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Calendars',exact:true}).click();
  await page.locator('.calendar-picker summary').click();
  await page.getByRole('button',{name:'S4U GENERAL View and edit',exact:true}).click();
  await page.getByRole('button',{name:'Month',exact:true}).click();
  await page.getByLabel('Calendar date').fill(day);
  const jessa=page.getByRole('checkbox',{name:'JESSA',exact:true});
  const office=page.getByRole('checkbox',{name:'Office',exact:true});
  await expect(page.locator('.calendar-subcalendar-toggle').filter({has:jessa})).toHaveCSS('background-color','rgb(119, 82, 147)');
  await expect(page.locator('.calendar-subcalendar-toggle').filter({has:office})).toHaveCSS('background-color','rgb(79, 181, 161)');
  const multi=page.locator('.calendar-mirror-entry').filter({hasText:title});
  const stripes='linear-gradient(#775293 0% 50%, #4fb5a1 50% 100%)';
  await expect(multi).toHaveCSS('--event-stripe',stripes);
  await office.uncheck();
  await expect(multi).toBeVisible();
  await expect(multi).toHaveCSS('--event-stripe',stripes);
  if (info.project.name!=='phone') {
    const single=page.locator('.calendar-mirror-entry').filter({hasText:'Office planning'});
    await single.hover();
    await expect(single).toHaveCSS('background-color','rgb(119, 82, 147)');
  }
});

test('an imported Teamsup client exposes the phone number in its description',async ({page},info)=>{
  await login(page,'dispatch@example.test');
  const day=manilaDay(new Date(Date.now()+86400000));
  const isb=info.project.name==='phone'?'ISB_98002':'ISB_98001';
  const name='Description Contact '+info.project.name;
  const title=isb+'_'+name;
  const created=await page.request.post('/api/calendars/event',{data:{op:'save',calendar_id:'general',
    details:{title,start_dt:day,end_dt:day,all_day:true,location:'Iloilo City',who:'Dispatch',
      notes:'Contact: 0917 000-1042',subcalendar_ids:[1]}}});
  expect(created.ok()).toBeTruthy();
  const {id}=await created.json();
  if (info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Clients',exact:true}).click();
  await page.getByRole('searchbox',{name:'Search clients by ID, name or location'}).fill(isb);
  await page.getByRole('button',{name,exact:true}).click();
  const phone=page.getByRole('link',{name:'Call 0917 000-1042',exact:true});
  await expect(phone).toBeVisible();
  await expect(phone).toHaveAttribute('href','tel:+639170001042');
  await expect(page.getByRole('heading',{name:'Tracking has not started'})).toBeVisible();
  const progress=page.locator('.progress-layout');
  await progress.screenshot({path:info.outputPath('project-progress-before-tracking.png')});
  await page.getByRole('button',{name:'Start project tracking',exact:true}).click();
  await expect(page.getByLabel('Client name',{exact:true})).toHaveValue(name);
  await page.getByLabel('Current project stage').selectOption('Installation');
  await page.getByLabel('Does the client want net metering?').selectOption('no');
  await page.getByRole('button',{name:'Save starting stage'}).click();
  await expect(page.locator('[aria-current="step"]')).toContainText('Installation');
  await expect(page.getByRole('list',{name:'Project stages'}).locator('[aria-current="step"]')).toContainText('Current stage');
  await progress.screenshot({path:info.outputPath('project-progress-active.png')});
  await page.getByRole('button',{name:'Record installation complete',exact:true}).click();
  await page.getByLabel('Milestone note (optional)').fill('Installation confirmed in the CRM.');
  await page.getByRole('button',{name:'Record installation complete',exact:true}).click();
  await expect(page.locator('[aria-current="step"]')).toContainText('System Turnover');
  await page.goto('/?calendarEvent='+id);
  await expect(page.getByRole('dialog',{name:title}).getByRole('link',{name:'Call 0917 000-1042',exact:true}))
    .toHaveAttribute('href','tel:+639170001042');
});

test('a Teamup follow-up call appears in project progress even before milestone sync',async ({page},info)=>{
  await login(page,'dispatch@example.test');
  const day=manilaDay(new Date(Date.now()+86400000));
  const commercial=info.project.name==='phone';
  const isb=commercial?'ISB_98012':'ISB_98011';
  const name='Follow-up client '+info.project.name;
  const created=await page.request.post('/api/calendars/event',{data:{op:'save',calendar_id:commercial?'commercial':'residential',
    details:{title:isb+'_'+name,start_dt:day,end_dt:day,all_day:true,location:'Iloilo City',who:'Dispatch',notes:'',subcalendar_ids:[commercial?4:3]}}});
  expect(created.ok()).toBeTruthy();
  const progress=await page.request.get('/api/clients/progress?isb='+isb);
  expect(await progress.json()).toEqual(expect.arrayContaining([expect.objectContaining({stage:'Proposal',source:'teamup'})]));
  await page.route(url=>url.pathname==='/api/clients/progress',route=>route.fulfill({json:[]}));
  if(info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Clients',exact:true}).click();
  await page.getByRole('searchbox',{name:'Search clients by ID, name or location'}).fill(isb);
  await page.getByRole('button',{name,exact:true}).click();
  await expect(page.getByText('IS-FOLLOW UP CALL',{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Follow-up stage found in Teamup'})).toBeVisible();
  await expect(page.locator('[aria-current="step"]')).toContainText('Quotation and Follow-up');
  await expect(page.locator('[aria-current="step"]')).toContainText('From Teamup');
  await page.getByRole('button',{name:'Start project tracking'}).click();
  await expect(page.getByLabel('Current project stage')).toHaveValue('Proposal');
});

test('Clients keeps ISB search and filters when returning from the progress tracker',async ({page},info)=>{
  await login(page);
  if(info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Clients',exact:true}).click();
  const cards=page.getByRole('list',{name:'Client records'});
  await expect(cards.getByRole('button',{name:'Elena Ramos',exact:true})).toBeVisible();
  await expect(cards.getByRole('button',{name:'Cecilia Tan',exact:true})).toBeVisible();
  const cardColors=await cards.getByRole('listitem').filter({hasText:/Elena Ramos|Cecilia Tan/}).evaluateAll(items=>
    items.map(item=>getComputedStyle(item).backgroundColor));
  expect(cardColors).toHaveLength(2);
  expect(new Set(cardColors).size).toBe(2);
  const unfilteredCount=await cards.getByRole('listitem').count();
  const columns=()=>cards.evaluate(node=>getComputedStyle(node).gridTemplateColumns.split(' ').length);
  expect(await columns()).toBe(info.project.name==='phone'?1:3);
  if(info.project.name==='desktop') {
    await page.setViewportSize({width:1024,height:900});
    expect(await columns()).toBe(2);
    await page.setViewportSize({width:1440,height:900});
  }
  const stage=page.getByRole('combobox',{name:'Stage',exact:true});
  await expect(stage).toHaveValue('all');
  const legend=page.getByRole('group',{name:'Stage legend'});
  const inquiry=legend.getByRole('button',{name:'Inquiry',exact:true});
  const elena=cards.getByRole('listitem').filter({hasText:'Elena Ramos'});
  const inquiryColor=await inquiry.evaluate(node=>getComputedStyle(node).backgroundColor);
  await expect(elena).toHaveCSS('background-color',inquiryColor);
  await inquiry.click();
  await expect(inquiry).toHaveAttribute('aria-pressed','true');
  await expect(stage).toHaveValue('Inquiry');
  await expect(elena).toBeVisible();
  await expect(cards.getByRole('button',{name:'Cecilia Tan',exact:true})).toHaveCount(0);
  await inquiry.click();
  await expect(stage).toHaveValue('all');
  await expect(cards.getByRole('listitem')).toHaveCount(unfilteredCount);
  await stage.selectOption('active');
  await expect(cards.getByRole('button',{name:'Cecilia Tan',exact:true})).toBeVisible();
  await stage.selectOption('Contract Signing');
  await expect(legend.getByRole('button',{name:'Contract Signing',exact:true})).toHaveAttribute('aria-pressed','true');
  const search=page.getByRole('searchbox',{name:'Search clients by ID, name or location'});
  await search.fill('isb-1021');
  await expect(cards.getByRole('listitem')).toHaveCount(1);
  await cards.getByRole('button',{name:'Cecilia Tan',exact:true}).click();
  await expect(page.getByRole('navigation',{name:'Client sections'}).getByRole('button',{name:'Progress'})).toHaveAttribute('aria-current','page');
  await expect(page.locator('[aria-current="step"]')).toContainText('Contract Signing');
  await expect(page.getByRole('button',{name:'Record net metering choice'})).toBeVisible();
  await page.getByRole('button',{name:'Back to Clients'}).click();
  await expect(search).toHaveValue('isb-1021');
  await expect(stage).toHaveValue('Contract Signing');
  await expect(cards.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button',{name:'Clear filters',exact:true}).click();
  await expect(search).toHaveValue('');
  await expect(stage).toHaveValue('all');
  await expect(cards.getByRole('listitem')).toHaveCount(unfilteredCount);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});

test('Clients offers a back to top button after scrolling the directory',async ({page},info)=>{
  await page.route(url=>url.pathname==='/api/clients',route=>route.fulfill({json:{calendars:[],cards:
    Array.from({length:36},(_,index)=>({id:null,isb:'ISB_'+(95000+index),name:'Sample client '+(index+1),
      address:'Iloilo City',owner:null,next_action:'',stage:null,visits:[]}))
  }}));
  await login(page);
  if(info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Clients',exact:true}).click();
  await expect(page.getByRole('list',{name:'Client records'}).getByRole('listitem')).toHaveCount(36);
  const backToTop=page.getByRole('button',{name:'Back to top',exact:true});
  await expect(backToTop).toHaveCount(0);
  await page.evaluate(()=>window.scrollTo(0,750));
  await expect(backToTop).toBeVisible();
  await backToTop.click();
  await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBe(0);
  await expect(page.getByRole('heading',{name:'Clients',exact:true})).toBeFocused();
  await expect(backToTop).toHaveCount(0);
});

test('view-only staff can read the progress of an assigned client',async ({page},info)=>{
  await login(page,'engineer@example.test');
  if(info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Clients',exact:true}).click();
  const cards=page.getByRole('list',{name:'Client records'});
  await expect(cards.getByRole('button',{name:'Elena Ramos',exact:true})).toHaveCount(0);
  await cards.getByRole('button',{name:'Guevarra Residence',exact:true}).click();
  await expect(page.getByRole('link',{name:'Call client',exact:true})).toHaveAttribute('href','tel:09170001039');
  await expect(page.locator('[aria-current="step"]')).toContainText('Site Assessment');
  await expect(page.getByRole('button',{name:'Start quotation and follow-up'})).toHaveCount(0);
});

test('the browser call button requests a call by client ID and shows a setup failure in the CRM',async ({page},info)=>{
  await page.route('**/api/snapshot',async route=>{
    const response=await route.fetch();
    const snapshot=await response.json();
    await route.fulfill({response,json:{...snapshot,browserVoiceEnabled:true}});
  });
  await login(page);
  if(info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Clients',exact:true}).click();
  await page.getByRole('button',{name:'Elena Ramos',exact:true}).click();
  const request=page.waitForRequest('**/api/clients/20000000-0000-4000-8000-000000000001/call');
  await page.getByRole('button',{name:'Call client',exact:true}).click();
  expect((await request).postDataJSON()).toEqual({});
  const dialog=page.getByRole('dialog',{name:'Call Elena Ramos'});
  await expect(dialog.getByText('+639170001042',{exact:true})).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveText('Browser calling is not configured.');
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  await expect(dialog).toBeHidden();
});

test('calendar cards switch views and view-only staff cannot edit events',async ({page},info)=>{
  await login(page,'engineer@example.test');
  if (info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Calendars',exact:true}).click();
  await page.getByRole('button',{name:'Teamup connections',exact:true}).click();
  const access=page.getByRole('dialog',{name:'Teamup connections'});
  await expect(access.getByText(/Only a CRM Admin/)).toBeVisible();
  await access.getByRole('button',{name:'Close dialog'}).click();
  const calendarPicker=page.locator('.calendar-picker summary');
  const calendarOptions=page.getByRole('group',{name:'Teamup calendars'});
  await expect(calendarPicker).toHaveText('All calendars');
  await calendarPicker.click();
  await expect(calendarOptions.getByRole('button')).toHaveCount(7);
  await calendarPicker.press('Escape');
  await expect(calendarOptions).toBeHidden();
  await page.getByRole('button',{name:'Week',exact:true}).click();
  await page.getByLabel('Calendar date').fill(manilaDay(new Date(Date.now()+86400000)));
  await expect(page.getByLabel('Weekly schedule in Philippine time')).toBeVisible();
  await expect(page.locator('.calendar-week-event').filter({hasText:'Office planning'})).toHaveCSS('background-color','rgb(119, 82, 147)');
  await page.getByRole('button',{name:'Month',exact:true}).click();
  await expect(page.locator('.calendar-mirror-entry').filter({hasText:'Office planning'})).toHaveCSS('background-color','rgb(119, 82, 147)');
  await page.getByRole('button',{name:'Agenda',exact:true}).click();
  await expect(page.getByRole('button',{name:'Office planning',exact:true})).toBeVisible();
  await expect(page.locator('.calendar-agenda-entry').filter({hasText:'Office planning'})).toHaveCSS('--event-stripe','#775293');
  await calendarPicker.click();
  await calendarOptions.getByRole('button',{name:/S4U GENERAL/}).click();
  await expect(calendarOptions).toBeHidden();
  await expect(page.getByRole('heading',{name:'S4U GENERAL agenda'})).toBeVisible();
  await expect(page.getByRole('button',{name:'S4U TECHNICAL INSTALLATION sample event',exact:true})).toHaveCount(0);
  const jessa=page.getByRole('checkbox',{name:'JESSA',exact:true});
  await jessa.uncheck();
  await expect(page.getByRole('button',{name:'Office planning',exact:true})).toHaveCount(0);
  await jessa.check();
  await page.getByRole('button',{name:'Combine calendars',exact:true}).click();
  await calendarPicker.click();
  await calendarOptions.getByRole('button',{name:/S4U TECHNICAL INSTALLATION/}).click();
  await expect(calendarPicker).toHaveText('2 calendars selected');
  await calendarPicker.press('Escape');
  await expect(page.getByRole('button',{name:'S4U TECHNICAL INSTALLATION sample event',exact:true})).toBeVisible();
  let officeEvent:{id:string;teamup_id:string;details:{start_dt:string}};
  await page.route('https://files.teamup.com/test-photo.png',route=>route.fulfill({contentType:'image/png',
    body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1bkAAAAASUVORK5CYII=','base64')}));
  await page.route(url=>url.pathname==='/api/calendars/event',async route=>{
    const response=await route.fetch();
    const popup=await response.json();
    if (popup.event.calendar_id==='general') officeEvent=popup.event;
    popup.teamup.images=[{src:'https://files.teamup.com/test-photo.png',alt:'Teamup site photo'}];
    popup.teamup.comments=[{id:'7',actor:'Teamup Dispatch',body:popup.event.calendar_id==='general'?'Layout approved':'Earlier visit notes',
      created_at:'2026-12-09T08:30:00+08:00',images:[]}];
    await route.fulfill({response,json:popup});
  });
  await page.getByRole('button',{name:'Office planning',exact:true}).click();
  const event=page.getByRole('dialog',{name:'Office planning'});
  await expect(event.getByText('Nico Dela Cruz')).toBeVisible();
  await expect.poll(()=>event.getByRole('img',{name:'Teamup site photo'}).evaluate((image:HTMLImageElement)=>image.naturalWidth)).toBe(1);
  await expect(event.getByText('Teamup Dispatch',{exact:true})).toBeVisible();
  await expect(event.getByText('Layout approved',{exact:true})).toBeVisible();
  await expect(event.getByRole('button',{name:'Edit event'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'New event'})).toHaveCount(0);
  await event.getByRole('button',{name:'Close dialog'}).click();
  const calendarDay=manilaDay(new Date(Date.now()+86400000));
  const snapshot=await page.request.get('/api/calendars?from='+calendarDay+'&to='+calendarDay);
  const earlier=(await snapshot.json()).events.find((visit:{calendar_id:string})=>visit.calendar_id==='technical');
  const earlierStart=new Date(Date.parse(officeEvent!.details.start_dt)-86400000).toISOString();
  await page.route(url=>url.pathname==='/api/clients',async route=>{
    const response=await route.fetch();
    const directory=await response.json();
    directory.cards.push({id:null,isb:'ISB_99000',name:'Imported demo client',address:'Iloilo City',stage:null,owner:null,next_action:'',
      visits:[{id:earlier.id,calendar_id:'technical',teamup_id:earlier.teamup_id,title:earlier.details.title,start:earlierStart,
        all_day:false,location:'Iloilo City',employee:'Nico Dela Cruz',cancelled:false,inferred:true},
      {id:officeEvent.id,calendar_id:'general',teamup_id:officeEvent.teamup_id,title:'Office planning',start:officeEvent.details.start_dt,
        all_day:false,location:'Iloilo City',employee:'Nico Dela Cruz',cancelled:false,inferred:true}]});
    await route.fulfill({response,json:directory});
  });
  if (info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Clients',exact:true}).click();
  await page.getByRole('list',{name:'Client records'}).getByRole('button',{name:'Imported demo client'}).click();
  const teamupDetails=page.locator('.client-teamup-details');
  await expect(teamupDetails.getByText('Sample event',{exact:true})).toBeVisible();
  await expect(teamupDetails.getByText('Layout approved',{exact:true})).toBeVisible();
  await expect.poll(()=>teamupDetails.getByRole('img',{name:'Teamup site photo'}).evaluate((image:HTMLImageElement)=>image.naturalWidth)).toBe(1);
  const timeline=teamupDetails.getByRole('list',{name:'Calendar events'});
  const latestEvent=timeline.getByRole('button',{name:/Office planning/});
  const earlierEvent=timeline.getByRole('button',{name:/S4U TECHNICAL INSTALLATION sample event/});
  await expect(timeline.getByRole('button').first()).toHaveText(/Office planning/);
  await expect(latestEvent).toHaveAttribute('aria-pressed','true');
  await earlierEvent.click();
  await expect(earlierEvent).toHaveAttribute('aria-pressed','true');
  await expect(teamupDetails.getByText('Earlier visit notes',{exact:true})).toBeVisible();
  await latestEvent.click();
  await expect(teamupDetails.getByText('Layout approved',{exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Imported demo client',exact:true})).toBeVisible();
  const clientTabs=page.getByRole('navigation',{name:'Client sections'});
  expect(await teamupDetails.evaluate(details=>{
    const panel=details.closest('section');
    return [panel?.previousElementSibling?.getAttribute('aria-label'),panel?.nextElementSibling?.getAttribute('aria-label')];
  })).toEqual(['Client summary','Client sections']);
  await page.getByRole('button',{name:'Minimize',exact:true}).click();
  await expect(teamupDetails).toBeHidden();
  await clientTabs.getByRole('button',{name:'Visits',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Teamup visits',exact:true})).toBeVisible();
  const expand=page.getByRole('button',{name:'Expand',exact:true});
  await expect(expand).toHaveAttribute('aria-expanded','false');
  await expect(teamupDetails).toBeHidden();
  await expand.click();
  await expect(teamupDetails.getByText('Layout approved',{exact:true})).toBeVisible();
  await clientTabs.getByRole('button',{name:'Tasks',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Client tasks',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Teamup visits',exact:true})).toHaveCount(0);
  await clientTabs.getByRole('button',{name:'Files',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Client files',exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Client tasks',exact:true})).toHaveCount(0);
  await clientTabs.getByRole('button',{name:'Progress',exact:true}).click();
  await expect(teamupDetails.getByText('Layout approved',{exact:true})).toBeVisible();
});

test('an admin can reach all six connection settings from the account menu and Calendars',async ({page},info)=>{
  if (info.project.name==='desktop') await page.setViewportSize({width:1024,height:650});
  await login(page,'admin@example.test');
  await page.getByLabel('Employee account').click();
  await page.getByRole('button',{name:'Teamup connections',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Settings',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Configure',exact:true})).toHaveCount(6);
  if (info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  const nav=page.getByRole('navigation',{name:'Workspace',exact:true});
  const settings=nav.getByRole('group',{name:'Administration'}).getByRole('button',{name:'Settings',exact:true});
  await expect(settings).toHaveAttribute('aria-current','page');
  await expect(settings).toBeInViewport({ratio:1});
  await nav.getByRole('button',{name:'Calendars',exact:true}).click();
  await page.getByRole('button',{name:'Teamup connections',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Settings',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Configure',exact:true})).toHaveCount(6);
  await page.locator('li').filter({hasText:'S4U GENERAL'}).getByRole('button',{name:'Configure'}).click();
  await expect(page.getByRole('dialog',{name:'S4U GENERAL'}).getByLabel('Teamup calendar ID')).toHaveValue('mockgeneral');
});

test('staff can review and reply to messages in the shared Conversations inbox',async ({page},info)=>{
  await login(page,'admin@example.test');
  if (info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Conversations',exact:true}).click();
  await page.getByRole('combobox',{name:'Channel',exact:true}).selectOption('instagram');
  await page.getByRole('button',{name:/Ria Villanueva/}).click();
  const conversation=page.getByRole('region',{name:'Selected conversation'});
  const messages=conversation.getByRole('log',{name:'Messages'});
  await expect(messages).toContainText('How much roof space');
  await conversation.getByRole('button',{name:'Create inquiry'}).click();
  const inquiry=page.getByRole('dialog',{name:'New inquiry'});
  await expect(inquiry.getByLabel('Instagram conversation')).toHaveValue(/How much roof space/);
  await page.keyboard.press('Escape');
  const reply='We can discuss that during a site assessment. '+info.project.name;
  await conversation.getByLabel('Reply').fill(reply);
  await conversation.getByRole('button',{name:'Send',exact:true}).click();
  await expect(messages).toContainText(reply);
  const client=conversation.getByRole('combobox',{name:'Linked client',exact:true});
  await client.selectOption({label:'ISB-1042 · Elena Ramos'});
  await expect(conversation.getByRole('heading',{name:'Elena Ramos',exact:true})).toBeVisible();
  await client.selectOption('');
  await expect(conversation.getByRole('heading',{name:'Ria Villanueva',exact:true})).toBeVisible();
});

test('Facebook history import processes multiple batches from Conversations',async ({page},info)=>{
  await login(page,'admin@example.test');
  const cursors:(string|null)[]=[];
  await page.route(url=>url.pathname==='/api/conversations',async route=>{
    if (route.request().method()==='POST') {
      const input=route.request().postDataJSON();
      expect(input.account_id).toBe('123');
      cursors.push(input.cursor);
      return route.fulfill({json:input.cursor===null?{processed:11,cursor:'second-batch'}:{processed:7,cursor:null}});
    }
    const response=await route.fetch();
    return route.fulfill({response,json:{...await response.json(),facebookImportPages:['123']}});
  });
  if (info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Conversations',exact:true}).click();
  await page.getByRole('button',{name:'Import Facebook history'}).click();
  await expect(page.getByText('Import complete. 18 messages processed.',{exact:true})).toBeVisible();
  expect(cursors).toEqual([null,'second-batch']);
});

test('Conversations keeps the inbox aligned and previews Facebook attachments',async ({page},info)=>{
  await login(page,'admin@example.test');
  const phone=info.project.name==='phone';
  await page.route(url=>url.pathname==='/api/conversations' && url.searchParams.has('thread'),async route=>{
    const response=await route.fetch();
    const data=await response.json();
    data.items[0].has_attachment=true;
    return route.fulfill({response,json:data});
  });
  await page.route(url=>url.pathname.startsWith('/api/conversations/attachments/'),async route=>{
    if (route.request().url().includes('preview=1')) {
      return route.fulfill({contentType:'image/png',
        body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1bkAAAAASUVORK5CYII=','base64')});
    }
    return route.fulfill({json:{items:[{id:'sample-photo',name:'Roof.png',kind:'image'}]}});
  });
  if (phone) await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Conversations',exact:true}).click();
  const inbox=page.getByRole('region',{name:'Conversation list'});
  const customer=inbox.getByRole('button',{name:/Elena Ramos/});
  const other=inbox.getByRole('button',{name:/Ria Villanueva/});
  const customerLeft=await customer.locator('strong').evaluate(element=>element.getBoundingClientRect().left);
  const otherLeft=await other.locator('strong').evaluate(element=>element.getBoundingClientRect().left);
  expect(customerLeft).toBe(otherLeft);
  await customer.click();
  const selected=page.getByRole('region',{name:'Selected conversation'});
  await selected.getByRole('button',{name:'Show attachments'}).click();
  const image=selected.getByRole('img',{name:'Roof.png'});
  await expect.poll(()=>image.evaluate((element:HTMLImageElement)=>element.naturalWidth)).toBe(1);
  await expect(selected.getByRole('link',{name:'Roof.png'})).toHaveAttribute('href',/sample-photo\?download=1$/);
  if(phone){
    await expect(inbox).toBeHidden();
    await selected.getByRole('button',{name:'Conversations',exact:true}).click();
    await expect(customer).toBeFocused();
  }
});

test('the Visits calendar plus opens the booking form on the chosen date',async ({page},info)=>{
  await login(page,'dispatch@example.test');
  const phone=info.project.name==='phone';
  if (phone) await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Visits',exact:true}).click();
  await page.getByRole('button',{name:'Next month',exact:true}).click();
  const [year,month]=manilaDay().split('-').map(Number);
  const nextMonth=new Date(Date.UTC(year,month,12,12));
  const day=nextMonth.toISOString().slice(0,10);
  const date=new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',month:'short',day:'numeric',year:'numeric'}).format(nextMonth);
  const calendar=page.locator('.calendar-grid');
  const dateButton=calendar.getByRole('button',{name:date,exact:true});
  const plus=calendar.getByRole('button',{name:'Schedule visit on '+date,exact:true});
  if (phone) {
    await expect(plus).toBeHidden();
    await dateButton.tap();
    await expect(plus).toBeVisible();
    await plus.tap();
  } else {
    await expect(plus).toHaveCSS('opacity','0');
    await dateButton.hover();
    await expect(plus).toHaveCSS('opacity','1');
    await page.getByRole('heading',{name:'Visits',exact:true}).hover();
    await expect(plus).toHaveCSS('opacity','0');
    await dateButton.focus();
    await page.keyboard.press('Tab');
    await expect(plus).toBeFocused();
    await page.keyboard.press('Enter');
  }
  const picker=page.getByRole('dialog',{name:'Choose a client'});
  await picker.locator('select[name=client]').selectOption({index:1});
  await picker.getByRole('button',{name:'Continue'}).click();
  const form=page.getByRole('dialog',{name:'Schedule visit'});
  await expect(form.getByLabel(/^Start/)).toHaveValue(day+'T09:00');
  await expect(form.getByLabel(/^End/)).toHaveValue(day+'T10:00');
});

test('the Visits calendar passes the chosen date to a mirrored Teamup booking',async ({page},info)=>{
  test.skip(info.project.name==='phone','The date handoff is shared between desktop and phone.');
  await page.route('**/api/snapshot',async route=>{
    const response=await route.fetch();
    if (!response.ok()) return route.fulfill({response});
    return route.fulfill({response,json:{...await response.json(),legacyCalendarManaged:true}});
  });
  await login(page,'dispatch@example.test');
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Visits',exact:true}).click();
  await page.getByRole('button',{name:'Next month',exact:true}).click();
  const [year,month]=manilaDay().split('-').map(Number);
  const nextMonth=new Date(Date.UTC(year,month,12,12));
  const day=nextMonth.toISOString().slice(0,10);
  const date=new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',month:'short',day:'numeric',year:'numeric'}).format(nextMonth);
  const calendar=page.locator('.calendar-grid');
  await calendar.getByRole('button',{name:date,exact:true}).hover();
  await calendar.getByRole('button',{name:'Schedule visit on '+date,exact:true}).click();
  const form=page.getByRole('dialog',{name:'New event'});
  await expect(form.getByLabel('From',{exact:true})).toHaveValue(day+'T09:00');
  await expect(form.getByLabel('To',{exact:true})).toHaveValue(day+'T10:00');
});

test('double-clicking a Month cell creates one mirrored Teamup event',async ({page},info)=>{
  await login(page,'dispatch@example.test');
  if (info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Calendars',exact:true}).click();
  await page.getByRole('button',{name:'Month',exact:true}).click();
  await page.locator('.calendar-picker summary').click();
  await page.getByRole('button',{name:/S4U GENERAL View and edit/i}).click();
  await page.getByRole('checkbox',{name:'Office',exact:true}).uncheck();
  const daysAhead=info.project.name==='phone'?7:6;
  const day=manilaDay(new Date(Date.now()+daysAhead*86400000));
  await page.getByLabel('Calendar date').fill(day);
  const cell=page.locator(`[data-calendar-day="${day}"]`);
  await cell.getByText(day.slice(-2),{exact:true}).dblclick();
  const form=page.getByRole('dialog',{name:'New event'});
  await expect(form.getByLabel('From',{exact:true})).toHaveValue(day+'T09:00');
  await expect(form.getByLabel('To',{exact:true})).toHaveValue(day+'T10:00');
  await expect(form.getByLabel('JESSA',{exact:true})).toBeChecked();
  const title='ISB-1042 Month cell test '+info.project.name;
  await form.getByLabel('Title',{exact:true}).fill(title);
  await form.getByRole('button',{name:'Save event'}).click();
  await expect(page.getByText('Event created in Teamup.',{exact:true})).toBeVisible();
  const entry=cell.getByRole('button',{name:new RegExp(title)});
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText('Synced');
  const snapshot=await page.request.get('/api/calendars?from='+day+'&to='+day);
  const saved=(await snapshot.json()).events.filter((event:{details:{title:string}})=>event.details.title===title);
  expect(saved).toHaveLength(1);
  expect(saved[0].teamup_id).toBeTruthy();
  const popup=await page.request.get('/api/calendars/event?id='+saved[0].id);
  const details=await popup.json();
  expect(details.teamup.version).toBe(saved[0].version);
  expect(details.client_isb).toBe('ISB-1042');
  expect(details.event.client_id).toBeNull();
  await entry.click();
  await page.getByRole('button',{name:'Edit event',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'Edit event'});
  await expect(editor.getByText('ISB-1042',{exact:true})).toBeVisible();
  await expect(editor.getByRole('combobox',{name:'Link to client'})).toHaveCount(0);
});

test('pasted description images sync to Teamup and append to existing images',async ({page},info)=>{
  await login(page,'dispatch@example.test');
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1bkAAAAASUVORK5CYII=';
  const paste=async (form:ReturnType<Page['getByRole']>)=>{
    await form.getByRole('textbox',{name:/Description/}).evaluate((input,data)=>{
      const transfer=new DataTransfer();
      transfer.items.add(new File([Uint8Array.from(atob(data),character=>character.charCodeAt(0))],'clipboard.png',{type:'image/png'}));
      input.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer}));
    },png);
    await expect(form.getByRole('img',{name:'Pasted image 1',exact:true})).toBeVisible();
  };
  if (info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Calendars',exact:true}).click();
  await page.locator('.calendar-picker summary').click();
  await page.getByRole('button',{name:'S4U GENERAL View and edit',exact:true}).click();
  await page.getByRole('button',{name:'New event',exact:true}).click();
  const form=page.getByRole('dialog',{name:'New event'});
  const title='Description image '+info.project.name;
  await form.getByLabel('Title',{exact:true}).fill(title);
  await form.getByRole('checkbox',{name:'JESSA',exact:true}).check();
  await form.getByRole('textbox',{name:'Description',exact:true}).fill('Installation sketch');
  await paste(form);
  const created=page.waitForResponse(response=>response.url().endsWith('/api/calendars/event') && response.request().method()==='POST');
  await form.getByRole('button',{name:'Save event',exact:true}).click();
  const {id,sync}=await (await created).json();
  expect(sync).toEqual({status:'Synced'});
  const endpoint='/api/calendars/event?id='+id;
  const initial=await (await page.request.get(endpoint)).json();
  expect(initial.teamup.images).toHaveLength(1);
  expect(initial.teamup.attachment_count).toBe(1);
  expect(initial.event.details.notes).toBe('Installation sketch');
  await page.goto('/?calendarEvent='+id);
  await page.getByRole('dialog',{name:title}).getByRole('button',{name:'Edit event',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'Edit event'});
  await paste(editor);
  await editor.getByRole('button',{name:'Save event',exact:true}).click();
  await expect(editor).toHaveCount(0);
  const updated=await (await page.request.get(endpoint)).json();
  expect(updated.event.details.notes).toBe('Installation sketch');
  expect(updated.teamup.images).toHaveLength(2);
  expect(updated.teamup.images).toContainEqual(initial.teamup.images[0]);
  expect(updated.teamup.attachment_count).toBe(2);
});

test('installation reminders scroll and search within the dashboard panel',async ({page})=>{
  await page.route(url=>url.pathname==='/api/calendars/installation-reminders',route=>route.fulfill({json:
    Array.from({length:12},(_,index)=>{
      const isb='ISB_'+(3201+index);
      const name='Residential client '+(index+1);
      return {id:String(index),calendar_id:'residential',sync_status:'Synced',isb,name,
        details:{title:'**DONE**'+isb+'_'+name,start_dt:'2026-12-19',all_day:true,location:'Iloilo City'}};
    })
  }));
  await login(page);
  const reminders=page.getByRole('region',{name:'Installation reminders',exact:true});
  await expect(reminders.getByRole('listitem')).toHaveCount(12);
  expect(await reminders.evaluate(element=>element.scrollHeight>element.clientHeight)).toBe(true);
  await reminders.evaluate(element=>{element.scrollTop=element.scrollHeight;});
  const search=page.getByRole('searchbox',{name:'Search installation reminders'});
  await search.fill('isb-3212');
  await expect(reminders.getByRole('listitem')).toHaveCount(1);
  await expect(reminders.getByRole('button',{name:'Residential client 12',exact:true})).toBeVisible();
  await search.fill('no matching client');
  await expect(page.getByText('No installation reminders match your search.')).toBeVisible();
  await expect(page.getByRole('heading',{name:'Dashboard',exact:true})).toBeVisible();
  await search.clear();
  await expect(reminders.getByRole('listitem')).toHaveCount(12);
  expect(await reminders.evaluate(element=>element.scrollTop)).toBe(0);
});

test('a Residential event can be marked DONE and moved to Installation',async ({page},info)=>{
  await login(page,'dispatch@example.test');
  const day=manilaDay(new Date(Date.now()+4*86400000));
  const example=info.project.name==='phone'
    ? {number:'1036',name:'Bayview Café',client:'20000000-0000-4000-8000-000000000003'}
    : {number:'1042',name:'Elena Ramos',client:'20000000-0000-4000-8000-000000000001'};
  const clientTitle='ISB_'+example.number+'_'+example.name+' '+info.project.name;
  const originalTitle='**AR**'+clientTitle;
  const assignedTitle='**BL**'+clientTitle;
  const title='**BL**DONE**'+clientTitle;
  const details={title:clientTitle,start_dt:day,end_dt:day,all_day:true,location:'Iloilo City',who:'Dispatch',
    notes:'Installation handoff',subcalendar_ids:[1]};
  const endpoint='/api/calendars/event';
  const missingLocation=await page.request.post(endpoint,{data:{op:'save',calendar_id:'residential',
    details:{...details,location:'  '},incharge_ids:['alex']}});
  expect(missingLocation.status()).toBe(422);
  expect((await missingLocation.json()).error).toContain('Teamup requires it for Residential events');
  const created=await page.request.post(endpoint,{data:{op:'save',calendar_id:'residential',
    client_id:example.client,details,incharge_ids:['alex']}});
  expect(created.ok()).toBeTruthy();
  const {id,sync}=await created.json();
  expect(sync).toEqual({status:'Synced'});
  const original=(await (await page.request.get(endpoint+'?id='+id)).json()).event;
  expect(original).toMatchObject({auto_incharge_title:true,details:{title:originalTitle}});
  const pending=await page.request.post(endpoint,{data:{op:'save',calendar_id:'residential',
    details:{...details,title:'**JS**ISB_1042_Elena Ramos DONE in client text '+info.project.name}}});
  expect(pending.ok()).toBeTruthy();
  const pendingId=(await pending.json()).id;
  const pendingEvent=(await (await page.request.get(endpoint+'?id='+pendingId)).json()).event;
  const rejected=await page.request.post(endpoint,{data:{op:'move_to_installation',id:pendingId,
    revision:pendingEvent.revision,confirmed:true,subcalendar_ids:[2]}});
  expect(rejected.status()).toBe(409);
  const alreadyAssignedTitle='ISB-90001 Installation reminder fixture '+info.project.name;
  let stillResidentialId='';
  for (const calendar_id of ['residential','technical']) {
    const eventTitle=calendar_id==='residential'?'**DONE**ISB_90001_Installation reminder fixture '+info.project.name:alreadyAssignedTitle;
    const response=await page.request.post(endpoint,{data:{op:'save',calendar_id,details:{...details,title:eventTitle}}});
    expect(response.ok()).toBeTruthy();
    if(calendar_id==='residential') stillResidentialId=(await response.json()).id;
  }
  const unnamed=await page.request.post(endpoint,{data:{op:'save',calendar_id:'residential',
    details:{...details,title:'**DONE**Unassigned installation handoff'}}});
  expect(unnamed.ok()).toBeTruthy();
  const {id:unnamedId}=await unnamed.json();
  const remindersEndpoint='/api/calendars/installation-reminders';
  const waitingIds=async()=>((await (await page.request.get(remindersEndpoint)).json()) as {id:string}[]).map(item=>item.id).sort();
  expect(await waitingIds()).toEqual([stillResidentialId,unnamedId].sort());
  await page.goto('/?calendarEvent='+id);
  const originalDialog=page.getByRole('dialog',{name:originalTitle});
  await expect(originalDialog.getByRole('button',{name:'Move to Installation'})).toHaveCount(0);
  await expect(originalDialog.getByText('Alex Reyes',{exact:true})).toBeVisible();
  await originalDialog.getByRole('button',{name:'Edit event',exact:true}).click();
  const residentialEditor=page.getByRole('dialog',{name:'Edit event'});
  const incharge=residentialEditor.getByRole('group',{name:'INCHARGE (required)'});
  await expect(incharge.getByRole('checkbox',{name:'Alex Reyes'})).toBeChecked();
  await incharge.getByRole('checkbox',{name:'ENGR. BAREND LUGER'}).check();
  await incharge.getByRole('checkbox',{name:'Alex Reyes'}).uncheck();
  await residentialEditor.getByLabel('Choose description images',{exact:true}).setInputFiles({
    name:'installation.png',mimeType:'image/png',
    buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1bkAAAAASUVORK5CYII=','base64')
  });
  await residentialEditor.getByRole('button',{name:'Save event',exact:true}).click();
  await page.goto('/?calendarEvent='+id);
  const assignedDialog=page.getByRole('dialog',{name:assignedTitle});
  await expect(assignedDialog.getByText('ENGR. BAREND LUGER',{exact:true})).toBeVisible();
  await assignedDialog.getByRole('button',{name:'Mark as DONE',exact:true}).click();
  const doneDialog=page.getByRole('dialog',{name:title});
  await expect(doneDialog.getByRole('button',{name:'Move to Installation'})).toBeVisible();
  await expect(doneDialog.getByRole('button',{name:'Mark as DONE',exact:true})).toHaveCount(0);
  const done=(await (await page.request.get(endpoint+'?id='+id)).json());
  expect(done.event).toMatchObject({id,calendar_id:'residential',teamup_id:original.teamup_id,sync_status:'Synced',
    details:{...details,title}});
  expect(done.incharge_ids).toEqual(['barend_luger']);
  expect(done.teamup.images).toHaveLength(1);
  expect(done.teamup.version).toBe(done.event.version);
  expect(done.event.version).not.toBe(original.version);
  const alreadyDone=await page.request.post(endpoint,{data:{op:'mark_residential_done',id,revision:done.event.revision}});
  expect(alreadyDone.ok()).toBeTruthy();
  expect((await (await page.request.get(endpoint+'?id='+id)).json()).event.details.title).toBe(title);
  await expect.poll(async()=>await (await page.request.get(remindersEndpoint)).json()).toEqual(expect.arrayContaining([
    expect.objectContaining({id,isb:'ISB-'+example.number,name:example.name})
  ]));
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Residential waiting for Installation'})).toBeVisible();
  await page.getByRole('button',{name:'Open Residential event for '+example.name}).click();
  await page.getByRole('dialog',{name:title}).getByRole('button',{name:'Move to Installation'}).click();
  const form=page.getByRole('dialog',{name:'Move to Installation'});
  await expect(form.getByRole('button',{name:'Confirm move'})).toBeDisabled();
  await form.getByRole('checkbox',{name:'Office',exact:true}).check();
  await form.getByRole('button',{name:'Confirm move'}).click();
  await expect(page.getByText('Move queued for Teamup sync.')).toBeVisible();
  const movedPopup=await (await page.request.get(endpoint+'?id='+id)).json();
  const moved=movedPopup.event;
  expect(moved).toMatchObject({id,calendar_id:'technical',client_id:original.client_id,sync_status:'Synced',
    details:{...details,title,notes:details.notes+'\n\nResidential INCHARGE: ENGR. BAREND LUGER',subcalendar_ids:[2]}});
  expect(moved.teamup_id).not.toBe(original.teamup_id);
  expect(movedPopup.teamup.images).toHaveLength(1);
  expect(movedPopup.teamup.images[0].alt).toBe(done.teamup.images[0].alt);
  expect(movedPopup.teamup.images[0].src).not.toBe(done.teamup.images[0].src);
  const snapshot=await (await page.request.get('/api/calendars?from='+day+'&to='+day)).json();
  expect(snapshot.events.filter((event:{details:{title:string}})=>event.details.title===title))
    .toEqual([expect.objectContaining({calendar_id:'technical',id})]);
  const again=await page.request.post(endpoint,{data:{op:'move_to_installation',id,revision:moved.revision,
    confirmed:true,subcalendar_ids:[1]}});
  expect(again.status()).toBe(409);
  const wrongCalendar=await page.request.post(endpoint,{data:{op:'mark_residential_done',id,revision:moved.revision}});
  expect(wrongCalendar.status()).toBe(409);
  if (info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Dashboard',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Dashboard',exact:true})).toBeVisible();
  expect(await waitingIds()).toEqual([stillResidentialId,unnamedId].sort());
  await expect(page.getByRole('button',{name:'Open Residential event for '+example.name})).toHaveCount(0);
  for (const eventId of [stillResidentialId,unnamedId]) {
    const popup=await (await page.request.get(endpoint+'?id='+eventId)).json();
    const cancelled=await page.request.post(endpoint,{data:{op:'cancel',id:eventId,revision:popup.event.revision,confirmed:true}});
    expect(cancelled.ok()).toBeTruthy();
  }
  await expect.poll(waitingIds).toEqual([]);
  await page.reload();
  await expect(page.getByRole('heading',{name:'Residential waiting for Installation'})).toHaveCount(0);

  const sampleDay=manilaDay(new Date(Date.now()+86400000));
  const sampleSnapshot=await (await page.request.get('/api/calendars?from='+sampleDay+'&to='+sampleDay)).json();
  const imported=sampleSnapshot.events.find((event:{calendar_id:string;teamup_id:string})=>
    event.calendar_id==='residential' && event.teamup_id==='sample-1');
  expect(imported.auto_incharge_title).toBe(false);
  const editImported=await page.request.post(endpoint,{data:{op:'save',id:imported.id,revision:imported.revision,
    calendar_id:'residential',details:imported.details,incharge_ids:['barend_luger']}});
  expect(editImported.ok()).toBeTruthy();
  const importedPopup=await (await page.request.get(endpoint+'?id='+imported.id)).json();
  expect(importedPopup.event.details.title).toBe(imported.details.title);
  expect(importedPopup.incharge_ids).toEqual(['barend_luger']);
});

test('dispatch creates from a Wednesday JESSA slot and reschedules the same Teamup event',async ({page},info)=>{
  await login(page,'dispatch@example.test');
  if (info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Calendars',exact:true}).click();
  await page.getByRole('button',{name:'Week',exact:true}).click();
  await page.locator('.calendar-picker summary').click();
  await page.getByRole('button',{name:/S4U GENERAL View and edit/i}).click();
  await page.getByRole('checkbox',{name:'Office',exact:true}).uncheck();
  const date=await page.getByLabel('Calendar date').inputValue();
  const wednesday=new Date(date+'T04:00:00Z');
  wednesday.setUTCDate(wednesday.getUTCDate()+3-wednesday.getUTCDay());
  const day=wednesday.toISOString().slice(0,10);
  const slot=page.locator('[data-slot="'+day+'-10"]');
  if (info.project.name==='phone') await slot.tap();
  else await slot.dblclick();
  const form=page.getByRole('dialog',{name:'New event'});
  const title='ISB-1042 Dispatch meeting '+info.project.name;
  await expect(form.getByLabel('From',{exact:true})).toHaveValue(day+'T10:00');
  await expect(form.getByLabel('To',{exact:true})).toHaveValue(day+'T11:00');
  await expect(form.getByLabel('JESSA',{exact:true})).toBeChecked();
  await expect(form.getByRole('combobox',{name:'Main calendar',exact:true})).toHaveValue('general');
  await form.getByLabel('Title',{exact:true}).fill(title);
  await form.getByLabel('Who',{exact:true}).fill('Dispatch team');
  await form.getByLabel('Where',{exact:true}).fill('Iloilo City');
  await expect(form.getByRole('link',{name:'Show on map'})).toHaveAttribute('href',/Iloilo%20City/);
  await form.getByLabel('Link to client').selectOption('20000000-0000-4000-8000-000000000001');
  await form.getByText('Attachments · CRM only',{exact:true}).click();
  const photo=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1bkAAAAASUVORK5CYII=','base64');
  await form.getByLabel('Choose files').setInputFiles({name:'site-photo.png',mimeType:'image/png',buffer:photo});
  await form.getByRole('button',{name:'Save event'}).click();
  const scheduled=page.locator('.calendar-week-event.timed').filter({hasText:title});
  await expect(scheduled).toBeVisible();
  const otherDay=new Date(date+'T04:00:00Z');
  otherDay.setUTCDate(otherDay.getUTCDate()+30);
  await page.getByLabel('Calendar date').fill(otherDay.toISOString().slice(0,10));
  const search=page.getByRole('search',{name:'Calendar events'});
  const isbMatches=await page.request.get('/api/calendars/search?q=isb_1042');
  expect((await isbMatches.json()).results).toEqual(expect.arrayContaining([expect.objectContaining({title})]));
  await search.getByRole('searchbox').fill(title);
  await search.getByRole('button',{name:'Search',exact:true}).click();
  await expect(page.getByLabel('Calendar date')).toHaveValue(day);
  await expect(scheduled).toHaveAttribute('data-calendar-highlight',/./);
  expect(await scheduled.evaluate(event=>getComputedStyle(event,'::after').content)).toBe('"↓"');
  await expect(scheduled).toBeFocused();
  await expect(scheduled).toBeInViewport();
  await scheduled.press('Enter');
  const details=page.getByRole('dialog',{name:title});
  await expect(details.getByText('Synced',{exact:true})).toBeVisible();
  await expect(details.getByRole('button',{name:'Print'})).toBeVisible();
  await expect(details.getByRole('button',{name:'Share'})).toBeVisible();
  await expect.poll(()=>details.getByRole('img',{name:'site-photo.png'}).evaluate((image:HTMLImageElement)=>image.naturalWidth)).toBe(1);
  await details.getByRole('button',{name:'Add comment'}).click();
  await details.getByLabel('CRM comment').fill('Check access to the site.');
  await details.getByRole('button',{name:'Post comment'}).click();
  await expect(details.getByText('Check access to the site.',{exact:true})).toBeVisible();
  await details.getByText('Attachments',{exact:true}).click();
  await expect(details.getByRole('link',{name:'site-photo.png'})).toBeVisible();
  const readEvent=async()=>{
    const response=await page.request.get('/api/calendars?from='+day+'&to='+day);
    const data=await response.json();
    return data.events.filter((item:{details:{title:string}})=>item.details.title===title);
  };
  const [before]=await readEvent();
  await details.getByRole('button',{name:'Edit event',exact:true}).click();
  const edit=page.getByRole('dialog',{name:'Edit event'});
  await edit.getByLabel('From',{exact:true}).fill(day+'T14:00');
  await edit.getByLabel('To',{exact:true}).fill(day+'T15:00');
  await edit.getByRole('button',{name:'Save event'}).click();
  await expect(scheduled).toContainText(/2:00\s*pm/i);
  expect(await scheduled.evaluate(node=>parseFloat((node as HTMLElement).style.top))).toBeCloseTo(14/24*100);
  const after=await readEvent();
  expect(after).toHaveLength(1);
  expect(after[0]).toMatchObject({id:before.id,teamup_id:before.teamup_id,client_id:before.client_id,sync_status:'Synced'});
  if (info.project.name==='phone') await page.getByRole('button',{name:'Open navigation'}).click();
  await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name:'Clients',exact:true}).click();
  await page.getByRole('list',{name:'Client records'}).getByRole('button',{name:'Elena Ramos',exact:true}).click();
  await expect(page.locator('[aria-current="step"]')).toContainText('Inquiry');
  const rescheduled=page.locator('.progress-moment').filter({hasText:'Visit rescheduled'}).filter({hasText:title});
  await expect(rescheduled).toHaveCount(1);
  await expect(rescheduled).toContainText(/2:00\s*pm/i);
  await expect(rescheduled).toContainText('Lea Villanueva');
  const clientSections=page.getByRole('navigation',{name:'Client sections'});
  await expect(page.getByRole('heading',{name:'Teamup details',exact:true})).toBeVisible();
  await clientSections.getByRole('button',{name:'Visits',exact:true}).click();
  await expect(page.getByRole('button',{name:title,exact:true})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Teamup details',exact:true})).toBeVisible();
  await clientSections.getByRole('button',{name:'Tasks',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Client tasks',exact:true})).toBeVisible();
  await clientSections.getByRole('button',{name:'Files',exact:true}).click();
  await expect(page.getByRole('link',{name:'Download site-photo.png',exact:true}).first()).toBeVisible();
  await page.goto('/?calendarEvent='+before.id);
  const shared=page.getByRole('dialog',{name:title});
  await expect(shared).toContainText(/2:00\s*pm/i);
  await page.emulateMedia({media:'print'});
  await expect(shared.getByText('Iloilo City')).toBeVisible();
  await expect(shared.getByRole('button',{name:'Share'})).toBeHidden();
  await page.emulateMedia({media:'screen'});
  await shared.getByRole('button',{name:'Edit event'}).click();
  await edit.getByLabel('Title',{exact:true}).fill('Unsaved dispatch draft');
  await page.route(url=>url.pathname==='/api/calendars/event' && url.searchParams.has('id'),async route=>{
    const response=await route.fetch();
    const view=await response.json();
    view.teamup.version='newer-teamup-version';
    await route.fulfill({response,json:view});
  });
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(edit.getByRole('status')).toContainText('A newer Teamup version is available');
  await expect(edit.getByLabel('Title',{exact:true})).toHaveValue('Unsaved dispatch draft');
  await expect(edit.getByRole('button',{name:'Save event'})).toBeDisabled();
  page.once('dialog',prompt=>prompt.dismiss());
  await page.keyboard.press('Escape');
  await expect(edit).toBeVisible();
});

test('intake blocks a client already in the imported directory',async ({page})=>{
  await page.route(url=>url.pathname==='/api/clients',route=>route.fulfill({json:{calendars:[],cards:[{
    id:null,isb:'ISB_1068',name:'DUPLICATE TEST CLIENT',address:'Iloilo City',owner:null,next_action:'',stage:null,visits:[],
  }]}}));
  await login(page);
  await page.getByRole('button',{name:'New inquiry',exact:true}).click();
  const intake=page.getByRole('dialog',{name:'New inquiry'});
  await intake.getByLabel('Client name').fill('Duplicate Test Client');
  await expect(intake.getByRole('alert')).toContainText('A client with this name already exists (ISB_1068).');
  await expect(intake.getByRole('button',{name:'Save for inbox review'})).toBeDisabled();
  await intake.getByLabel('Assigned client ID').fill('ISB-1068');
  await expect(intake.getByRole('alert')).toHaveText('A client with this name and ID already exists (ISB_1068).');
  await expect(intake.getByRole('button',{name:'Create new lead'})).toBeDisabled();
});

test('staff can review intake with an attachment, assign work, book a visit and download',async ({page},info)=>{
  const phone=info.project.name==='phone';
  const filename=info.project.name+'-bill.txt';
  const taskTitle='Confirm estimated usage '+info.project.name;
  const address='Pavia test site '+info.project.name;
  await login(page);
  await expect(page.getByText('Sample records · AI extraction, Teamup and storage are simulated')).toBeVisible();
  await expect(page.getByRole('heading',{name:'Next actions'})).toBeVisible();
  await page.screenshot({path:info.outputPath('dashboard.png'),fullPage:true});

  async function navigate(name:string) {
    if(phone) await page.getByRole('button',{name:'Open navigation'}).click();
    await page.getByRole('navigation',{name:'Workspace',exact:true}).getByRole('button',{name,exact:true}).click();
  }

  await navigate('Pipeline');
  await expect(page.getByRole('button',{name:phone?'List':'Board',exact:true})).toHaveAttribute('aria-pressed','true');
  if(!phone) {
    await page.getByRole('region',{name:'Inquiry',exact:true}).getByRole('button',{name:'Elena Ramos',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Project progress'})).toBeVisible();
    await page.getByRole('button',{name:'Back to Pipeline'}).click();
  }
  await page.getByRole('button',{name:'List',exact:true}).click();
  await page.getByRole('combobox',{name:'Stage',exact:true}).selectOption('Inquiry');
  await expect(page.getByRole('button',{name:'Elena Ramos',exact:true})).toBeVisible();
  await page.getByRole('searchbox',{name:'Search clients by ID, name or location'}).fill('Pavia');
  await expect(page.getByRole('heading',{name:'Clients',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Elena Ramos',exact:true})).toBeVisible();

  await page.getByRole('button',{name:'New inquiry',exact:true}).click();
  const intake=page.getByRole('dialog',{name:'New inquiry'});
  await intake.getByRole('button',{name:'Use sample message'}).click();
  await intake.getByRole('button',{name:'Extract sample draft'}).click();
  await expect(intake.getByLabel('Client name')).toHaveValue('Elena Ramos');
  await expect(intake.getByText('Possible matches')).toBeVisible();
  const sourceBox=await intake.getByRole('region',{name:'Source and attachments'}).boundingBox();
  const reviewBox=await intake.getByRole('region',{name:'Review inquiry details'}).boundingBox();
  expect(sourceBox).toBeTruthy();
  expect(reviewBox).toBeTruthy();
  if(phone) expect(reviewBox!.y).toBeGreaterThan(sourceBox!.y);
  else expect(reviewBox!.x).toBeGreaterThan(sourceBox!.x);
  await expect(intake.getByRole('alert')).toContainText('A client with this name already exists (ISB-1042).');
  await expect(intake.getByRole('button',{name:'Save for inbox review'})).toBeDisabled();
  await intake.getByLabel('Assigned client ID').fill('isb_1042');
  await expect(intake.getByRole('alert')).toHaveText('A client with this name and ID already exists (ISB-1042).');
  await expect(intake.getByRole('button',{name:'Link to existing client'})).toBeDisabled();
  const inquiryName=phone?'Elena Ramos Santos':'Elena Ramos Reyes';
  await intake.getByLabel('Assigned client ID').fill('');
  await intake.getByLabel('Client name').fill(inquiryName);
  await intake.getByLabel('Attachments',{exact:true}).setInputFiles({name:filename,mimeType:'text/plain',buffer:Buffer.from('Demo electricity bill')});
  await intake.getByLabel('I verified the inquiry details.').check();
  await intake.getByRole('button',{name:'Save for inbox review'}).click();
  await expect(page.getByRole('heading',{name:'Inbox Review',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Review inquiry',exact:true}).click();
  const review=page.getByRole('dialog',{name:'Review inquiry'});
  await expect(review.getByRole('link',{name:filename})).toBeVisible();
  await review.getByLabel('Assigned client ID').fill('ISB-1042');
  await review.getByLabel('I verified the inquiry details.').check();
  await review.getByRole('button',{name:'Link to existing client'}).click();
  await expect(page.getByRole('heading',{name:'Elena Ramos',exact:true})).toBeVisible();
  await expect(page.locator('.client-heading').getByText('ISB-1042')).toBeVisible();

  await page.getByRole('button',{name:'New inquiry',exact:true}).click();
  await intake.getByLabel('Client name').fill(inquiryName.toUpperCase());
  await intake.getByLabel('Assigned client ID').fill('isb-1042');
  await expect(intake.getByRole('alert')).toHaveText('An inquiry with this client name and ID already exists.');
  await expect(intake.getByRole('button',{name:'Link to existing client'})).toBeDisabled();
  await intake.getByLabel('Assigned client ID').fill('ISB-1039');
  await expect(intake.getByRole('alert')).toHaveCount(0);
  await expect(intake.getByRole('button',{name:'Link to existing client'})).toBeEnabled();
  await intake.getByRole('button',{name:'Close dialog'}).click();

  await page.getByRole('button',{name:'Add task',exact:true}).click();
  const task=page.getByRole('dialog',{name:'Add task'});
  await task.getByLabel('Task',{exact:true}).fill(taskTitle);
  await task.getByRole('combobox',{name:'Assignee'}).selectOption({label:'Paolo Santos'});
  await task.getByLabel('Due date').fill('2027-01-03');
  await task.getByRole('button',{name:'Add task',exact:true}).click();
  await expect(task).toBeHidden();
  await page.getByRole('navigation',{name:'Client sections'}).getByRole('button',{name:'Tasks',exact:true}).click();
  await expect(page.getByRole('button',{name:taskTitle,exact:true})).toBeVisible();

  await page.getByRole('button',{name:'Schedule visit',exact:true}).click();
  const visit=page.getByRole('dialog',{name:'Schedule visit'});
  await visit.getByRole('combobox',{name:'Engineer'}).selectOption({label:'Nico Dela Cruz'});
  await visit.getByLabel('Start · Manila time').fill('2027-01-04T09:00');
  await visit.getByLabel('End · Manila time').fill('2027-01-04T08:00');
  await visit.getByLabel('Panay field visits').check();
  await visit.getByLabel('Site address').fill(address);
  await visit.getByLabel('I confirmed the date, time and destination calendar.').check();
  await visit.getByRole('button',{name:'Confirm booking'}).click();
  await expect(visit.getByRole('alert')).toBeVisible();
  await expect(visit.getByLabel('Site address')).toHaveValue(address);
  await visit.getByLabel('End · Manila time').fill('2027-01-04T10:00');
  await visit.getByRole('button',{name:'Save tentative'}).click();
  const visitRow=page.locator('.visit-record').filter({hasText:address});
  await expect(visitRow.getByText('Tentative',{exact:true})).toBeVisible();
  await visitRow.getByRole('button',{name:'Edit visit'}).click();
  const edit=page.getByRole('dialog',{name:'Edit visit'});
  await edit.getByLabel('I confirmed the date, time and destination calendar.').check();
  await edit.getByRole('button',{name:'Confirm booking'}).click();
  await expect(visitRow.getByText('Simulated sync')).toBeVisible();
  await expect(visitRow.getByRole('link',{name:'Get directions'})).toHaveAttribute('href',/maps\/dir/);

  await page.getByRole('button',{name:'Upload file',exact:true}).click();
  const upload=page.getByRole('dialog',{name:'Upload file'});
  const documentName=info.project.name+'-assessment.txt';
  await upload.getByLabel(/^File/).setInputFiles({name:documentName,mimeType:'text/plain',buffer:Buffer.from('Assessment notes')});
  await upload.getByRole('button',{name:'Upload file',exact:true}).click();
  const fileRow=page.locator('.record').filter({hasText:documentName});
  await expect(fileRow.getByText('Available in CRM')).toBeVisible();
  await expect(fileRow.getByText('Sync archive pending')).toBeVisible();
  await expect(page.getByRole('link',{name:'Download '+filename})).toBeVisible();
  const downloading=page.waitForEvent('download');
  await fileRow.getByRole('link',{name:'Download '+documentName}).click();
  const download=await downloading;
  expect(download.suggestedFilename()).toBe(documentName);
  expect(await readFile(await download.path(),'utf8')).toBe('Assessment notes');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
  await page.screenshot({path:info.outputPath('client-files.png'),fullPage:true});

  await navigate('Visits');
  await expect(page.getByRole('button',{name:'Month',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.calendar-grid')).toBeVisible();
  await page.getByRole('button',{name:'Next month',exact:true}).click();
  await page.getByRole('button',{name:'Previous month',exact:true}).click();
  await page.getByRole('button',{name:'Agenda',exact:true}).click();
  await expect(page.locator('.visit-record').filter({hasText:address})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
});

test('engineer can reach assigned visits and upload from the phone agenda',async ({page},info)=>{
  test.skip(info.project.name!=='phone','Phone agenda flow');
  await login(page,'engineer@example.test');
  await page.getByRole('button',{name:'My visits'}).click();
  const firstVisit=page.locator('.visit-record').first();
  await expect(firstVisit.getByRole('link',{name:'Get directions'})).toBeVisible();
  await firstVisit.getByRole('button',{name:'Upload photos'}).click();
  const photo=page.getByRole('dialog',{name:'Upload photos'});
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/khoAAAAASUVORK5CYII=','base64');
  await photo.getByLabel(/^Photo/).setInputFiles({name:'site-photo.png',mimeType:'image/png',buffer:png});
  await photo.getByRole('button',{name:'Upload photo',exact:true}).click();
  await expect(page.getByRole('link',{name:'Download site-photo.png'})).toBeVisible();
});
