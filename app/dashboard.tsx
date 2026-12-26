'use client';
import {useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,CalendarDays,Camera,ChartColumn,ChevronDown,ClipboardList,Columns3,FileText,FolderOpen,History,Inbox,LayoutDashboard,List,LogOut,MapPin,Menu,MessageCircle,PanelLeftClose,PanelLeftOpen,Phone,Plus,RefreshCw,Search,Settings,Users,Zap} from 'lucide-react';
import {clientBrowserPhone,clientCallHref,demoPassword,employeeTeams,manilaDay,projectStage,projectStages,type Calendar,type Client,type Employee,type Inquiry,type Proposal,type Snapshot,type Task,type Visit} from '../lib/model';
import {api,write,Field,RecordForm,ClientForm,EmployeeForm,EmployeeTeamField,FileForm,IntakeForm,ProposalForm,TaskForm,VisitForm,type IntakeSeed} from './forms';
import {CalendarSetup,CalendarWorkspace} from './calendar-workspace';
import type {TeamupFollowUp} from './calendar-event-dialog';
import {ActivityRows,Brand,ClientList,Dialog,Empty,FileRows,MonthCalendar,Section,Stage,TaskRows,VisitRows,cityOf,dateLabel,dayOf,dueOf} from './workspace-ui';
import {ClientProgress,ClientTeamupDetails,DirectoryBackToTop,DirectoryCards,DirectoryStageLegend,DirectoryVisits,clientColorStyle,nextAction} from './client-directory';
import {clientIdSearchKey,filterCards,isClosed,searchText,type Directory} from '../lib/client-directory';
import {ClientAssessmentFiles,ClientAssessments} from './client-assessments';
import {ClientDriveStatus} from './client-drive-status';
import {BrowserCall} from './browser-call';
import {InstallationReminders} from './installation-reminders';
import {QuotationWorkspace} from './quotation-workspace';
import {NetMeteringWorkspace} from './net-metering-workspace';
import {ChatWidget} from './chat-widget';
import {ConversationsWorkspace} from './conversations-workspace';
import {AnalyticsWorkspace} from './analytics-workspace';
import {canManageConversations} from '../lib/meta-conversations-model';
import {isBoolean,useWorkspacePreference} from './workspace-preferences';

type Session = {employee:Employee;demo:boolean;calendars:Calendar[];teamupUrl:string|null;teamupCalendar:string|null;legacyCalendarManaged:boolean;browserVoiceEnabled:boolean;data:Snapshot};
const navigation = {Dashboard:LayoutDashboard,Analytics:ChartColumn,Clients:Users,Pipeline:Columns3,'Inbox Review':Inbox,Conversations:MessageCircle,Quotations:FileText,'Net Metering':Zap,'My Tasks':ClipboardList,Visits:MapPin,Calendars:CalendarDays,Settings};
type Screen = keyof typeof navigation;
const navigationGroups:ReadonlyArray<{id:string;label:string;screens:readonly Screen[]}> = [
  {id:'overview',label:'Overview',screens:['Dashboard','Analytics']},
  {id:'sales',label:'Sales & Intake',screens:['Clients','Pipeline','Quotations','Conversations','Inbox Review']},
  {id:'operations',label:'Operations',screens:['My Tasks','Visits','Calendars','Net Metering']},
  {id:'administration',label:'Administration',screens:['Settings']}
];
type ClientTab = 'Overview'|'Progress'|'Tasks'|'Visits'|'Assessments'|'Files'|'Activity';
type Editor = {kind:'intake';review?:Inquiry;seed?:IntakeSeed}|{kind:'client'|'file';client:Client}|{kind:'pick-task'|'employee'}|{kind:'pick-visit';day?:string}|
  {kind:'task';client:Client;task?:Task}|{kind:'visit';client:Client;visit?:Visit;day?:string}|{kind:'cancel';client:Client;visit:Visit}|
  {kind:'proposal';client:Client;proposal?:Proposal}|{kind:'employee-team';person:Employee};
const currency = new Intl.NumberFormat('en-PH',{style:'currency',currency:'PHP'});

function useTabTransition<Element extends HTMLElement>(tab:Screen|ClientTab) {
  const content=useRef<Element>(null);
  useLayoutEffect(()=>{
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const transition=content.current?.animate([{opacity:.65},{opacity:1}],{duration:180,easing:'ease-out'});
    return ()=>transition?.cancel();
  },[tab]);
  return content;
}

function Login({demo,onLogin}:{demo:boolean;onLogin:()=>Promise<void>}) {
  const [email,setEmail]=useState(demo?'intake@example.test':'');
  return <main className="login-shell"><section className="login-card">
    <Brand/><h1>Employee sign-in</h1>
    <p className="muted">Sign in with your approved employee email and password.</p>
    {demo && <div className="notice">Sample workspace · Demo password <strong>{demoPassword}</strong><div className="actions">
      <button className="text-link" onClick={()=>setEmail('admin@example.test')}>Use demo admin</button>
      <button className="text-link" onClick={()=>setEmail('engineer@example.test')}>Use demo engineer</button>
    </div></div>}
    <RecordForm label="Sign in" pendingLabel="Signing in…" submit={async form=>{
      await api('auth/login',{email:email.trim(),password:String(form.get('password'))});
      await onLogin();
    }}>
      <Field title="Email address" wide><input type="email" autoComplete="username" required value={email} onChange={event=>setEmail(event.target.value)}/></Field>
      <Field title="Password" wide><input name="password" type="password" autoComplete="current-password" maxLength={1024} required/></Field>
    </RecordForm>
  </section></main>;
}

export default function Workspace({demo}:{demo:boolean}) {
  const [session,setSession]=useState<Session|null>();
  const [screen,setScreen]=useState<Screen>('Dashboard');
  const [netMeteringClient,setNetMeteringClient]=useState<string>();
  const [quotationClient,setQuotationClient]=useState<string>();
  const [sharedEvent,setSharedEvent]=useState<string>();
  const [calendarVisitDay,setCalendarVisitDay]=useState<string>();
  const [clientId,setClientId]=useState<string>();
  const [tab,setTab]=useState<ClientTab>('Overview');
  const workspaceContent=useTabTransition<HTMLElement>(screen);
  const clientTabContent=useTabTransition<HTMLDivElement>(tab);
  const [editor,setEditor]=useState<Editor>();
  const [navOpen,setNavOpen]=useState(false);
  const [calendarAccessOpen,setCalendarAccessOpen]=useState(false);
  const [query,setQuery]=useState('');
  const [stage,setStage]=useState('');
  const [owner,setOwner]=useState('');
  const [directoryStage,setDirectoryStage]=useState('all');
  const [directoryCalendar,setDirectoryCalendar]=useState('');
  const [directoryOwner,setDirectoryOwner]=useState('');
  const [selectedIsb,setSelectedIsb]=useState<string>();
  const [importedFollowUp,setImportedFollowUp]=useState<TeamupFollowUp|null>(null);
  const [directory,setDirectory]=useState<Directory>();
  const [directoryError,setDirectoryError]=useState('');
  const [directoryVersion,setDirectoryVersion]=useState(0);
  const [view,setView]=useState<'Board'|'List'>();
  const [visitView,setVisitView]=useState<'Month'|'Agenda'>('Month');
  const [month,setMonth]=useState(()=>manilaDay().slice(0,7));
  const [day,setDay]=useState('');
  const [engineer,setEngineer]=useState('');
  const [notice,setNotice]=useState<{message:string;error?:boolean}>();
  const [busy,setBusy]=useState<string>();
  const [refreshing,setRefreshing]=useState(false);
  const refresh=useCallback(async (initial=false)=>{
    setRefreshing(true);
    try {setSession(await api<Session>('snapshot'));setDirectoryVersion(version=>version+1);}
    catch(error) {
      const message=(error as Error).message;
      if(initial || message.startsWith('Sign in')) setSession(null);
      if(!message.startsWith('Sign in')) setNotice({message,error:true});
    } finally {setRefreshing(false);}
  },[]);
  useEffect(()=>{void refresh(true);},[refresh]);
  useEffect(()=>{
    const id=new URLSearchParams(window.location.search).get('calendarEvent');
    if (id && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) {
      setSharedEvent(id);setScreen('Calendars');
    }
  },[]);
  const employeeId=session?.employee.id;
  const preferenceScope=employeeId?'solana4u:'+(session?.demo?'demo':'live')+':'+employeeId:undefined;
  const [sidebarCollapsed,setSidebarCollapsed]=useWorkspacePreference(preferenceScope && preferenceScope+':sidebar',false,isBoolean);
  const directoryActive=screen==='Clients' || screen==='Quotations' || screen==='Analytics' || editor?.kind==='intake' || Boolean(clientId || selectedIsb);
  useEffect(()=>{
    if (!employeeId || !directoryActive) return;
    let active=true;
    let generation=0;
    async function load() {
      if (document.hidden) return;
      const request=++generation;
      try {
        const latest=await api<Directory>('clients');
        if (active && request===generation) {setDirectory(latest);setDirectoryError('');}
      } catch (error) {
        if (active && request===generation) {setDirectory(undefined);setDirectoryError((error as Error).message);}
      }
    }
    void load();
    window.addEventListener('focus',load);
    const timer=window.setInterval(load,15000);
    return ()=>{active=false;window.clearInterval(timer);window.removeEventListener('focus',load);};
  },[directoryActive,employeeId,directoryVersion]);
  const trackedStage=clientId?session?.data.clients.find(client=>client.id===clientId)?.stage:undefined;
  const latestTrackedStage=clientId?directory?.cards.find(card=>card.id===clientId)?.stage:undefined;
  useEffect(()=>{
    if (tab==='Progress' && trackedStage && latestTrackedStage && trackedStage!==latestTrackedStage) void refresh();
  },[tab,trackedStage,latestTrackedStage,refresh]);
  useEffect(()=>{
    if (!employeeId || (!clientId && screen!=='Visits') || (clientId && !['Visits','Progress','Activity'].includes(tab))) return;
    let active=true;
    async function reloadActivity() {
      if (document.hidden) return;
      try {
        const latest=await api<Session>('snapshot');
        if (active) setSession(current=>current?.employee.id===latest.employee.id?latest:current);
      } catch {}
    }
    if (tab==='Activity' && clientId) void reloadActivity();
    const timer=window.setInterval(reloadActivity,15000);
    return ()=>{active=false;window.clearInterval(timer);};
  },[clientId,employeeId,screen,tab]);
  useEffect(()=>{
    const mobile=window.matchMedia('(max-width: 800px)');
    const choose=()=>setView(current=>current ?? (mobile.matches?'List':'Board'));
    choose();
  },[]);
  function closeClient() {setClientId(undefined);setSelectedIsb(undefined);}
  function clearDirectoryFilters() {
    setQuery('');setDirectoryStage('all');setDirectoryCalendar('');setDirectoryOwner('');
  }
  function navigate(next:Screen) {setScreen(next);setNetMeteringClient(undefined);setQuotationClient(undefined);setCalendarVisitDay(undefined);closeClient();setNavOpen(false);window.scrollTo(0,0);}
  function open(id:string,next:ClientTab='Overview') {setSelectedIsb(undefined);setClientId(id);setTab(next);setNavOpen(false);window.scrollTo(0,0);}
  function openTeamupEvent(id:string) {setSharedEvent(id);navigate('Calendars');}
  async function done(message='Changes saved.') {setEditor(undefined);setNotice({message});await refresh();}
  async function act(operation:unknown,message='Changes saved.',id?:string) {
    setBusy(id);
    try {await write(operation);await done(message);}
    catch(error) {setNotice({message:(error as Error).message,error:true});}
    finally {setBusy(undefined);}
  }
  async function signOut() {
    try {await api('auth/logout',{});setSession(null);setNotice(undefined);setEditor(undefined);setQuery('');setStage('');setOwner('');
      setDirectory(undefined);setDirectoryError('');clearDirectoryFilters();
      setDay('');setEngineer('');navigate('Dashboard');}
    catch(error) {setNotice({message:(error as Error).message,error:true});}
  }
  if(session===undefined) return <main className="login-shell"><section className="login-card"><Brand/><p role="status">Loading workspace…</p></section></main>;
  if(!session) return <><Login demo={demo} onLogin={()=>refresh(true)}/>{notice && <p className="login-alert error" role="alert">{notice.message}</p>}</>;
  const {employee,data,calendars,teamupUrl,teamupCalendar,legacyCalendarManaged}=session;
  const isEngineer=employee.role==='Engineer';
  const isAdmin=employee.role==='Admin';
  const canManageLegacy=!isEngineer && !legacyCalendarManaged;
  const today=manilaDay();
  const byClient=(id:string)=>data.clients.find(card=>card.id===id);
  const selectedCard=selectedIsb ? directory?.cards.find(card=>card.isb.toLowerCase()===selectedIsb) : undefined;
  const current=clientId?byClient(clientId):selectedCard?.id?byClient(selectedCard.id):undefined;
  const callHref=current && clientCallHref(current.contact);
  const browserPhone=session.browserVoiceEnabled && current && clientBrowserPhone(current.contact);
  const imported=selectedCard && !selectedCard.id ? selectedCard : undefined;
  const currentVisits=directory?.cards.find(card=>card.id===current?.id)?.visits ?? [];
  const currentFiles=current ? data.files.filter(file=>file.client_id===current.id ||
    (!file.client_id && file.calendar_event_id && currentVisits.some(visit=>visit.id===file.calendar_event_id))) : [];
  const legacyVisitIds=new Set(data.visits.map(visit=>visit.id));
  const person=(id:string|null)=>data.employees.find(item=>item.id===id)?.name ?? 'Unassigned';
  const myTasks=data.tasks.filter(task=>task.assignee===employee.id && task.status!=='Done');
  const pending=data.inquiries.filter(inquiry=>!inquiry.client_id);
  const overdue=myTasks.filter(task=>!!dueOf(task) && dueOf(task)!<today);
  const dueToday=myTasks.filter(task=>dueOf(task)===today);
  const todayVisits=data.visits.filter(visit=>visit.status==='Scheduled' && dayOf(visit.starts_at)===today);
  const activeProjects=data.clients.filter(card=>!isClosed(card.stage));
  const searchResults=data.clients.filter(card=>clientIdSearchKey(card.isb).includes(clientIdSearchKey(query))
    || [card.name,card.address].some(value=>searchText(value).includes(searchText(query))));
  const filtered=searchResults.filter(card=>(!stage || projectStage(card.stage)===stage) && (!owner || card.owner===owner));
  const directoryResults=filterCards(directory?.cards ?? [],query,directoryStage,directoryCalendar,directoryOwner);
  const directoryFiltered=Boolean(query.trim() || directoryStage!=='all' || directoryCalendar || directoryOwner);
  const agenda=data.visits.filter(visit=>(!day || dayOf(visit.starts_at)===day) && (!engineer || visit.engineer===engineer));
  const agendaDays=[...new Set(agenda.map(visit=>dayOf(visit.starts_at)))];
  const monthVisits=data.visits.filter(visit=>!engineer || visit.engineer===engineer);
  const selectedDay=day || today;
  const selectedVisits=monthVisits.filter(visit=>dayOf(visit.starts_at)===selectedDay);
  function scheduleVisit(date:string) {
    if (canManageLegacy) setEditor({kind:'pick-visit',day:date});
    else {
      navigate('Calendars');
      setCalendarVisitDay(date);
    }
  }
  const taskGroups={
    Overdue:myTasks.filter(task=>task.status!=='Pending' && !!dueOf(task) && dueOf(task)!<today),
    Today:myTasks.filter(task=>task.status!=='Pending' && dueOf(task)===today),
    Upcoming:myTasks.filter(task=>task.status!=='Pending' && (!dueOf(task) || dueOf(task)!>today)),
    Pending:myTasks.filter(task=>task.status==='Pending')
  };
  const canUseConversations=canManageConversations(employee);
  const currentScreen=current?'Clients':screen;
  const nav=<nav className="workspace-nav" aria-label="Workspace">{navigationGroups.map(({id,label,screens})=>{
    const items=screens.filter(item=>(isAdmin || item!=='Settings') &&
      (!isEngineer || (item!=='Inbox Review' && item!=='Analytics')) && (canUseConversations || item!=='Conversations'));
    if (!items.length) return null;
    return <div className="nav-group" data-nav-group={id} role="group" aria-label={label} key={id}>
      <p className="nav-group-label" aria-hidden="true">{label}</p>
      {items.map(item=>{
        const Icon=navigation[item];
        return <button type="button" key={item} aria-label={item} title={item} aria-current={item===currentScreen?'page':undefined} onClick={()=>navigate(item)}>
          <Icon size={18} aria-hidden="true"/><span className="nav-label">{item}</span>
        </button>;
      })}
    </div>;
  })}</nav>;
  const showTasks=(tasks:Task[],showClient=true)=><TaskRows tasks={tasks} client={byClient} person={person} open={id=>open(id,'Tasks')} showClient={showClient} busy={busy}
    edit={task=>{const card=byClient(task.client_id);if(card)setEditor({kind:'task',client:card,task});}}
    complete={task=>void act({op:'task_status',id:task.id,status:'Done',pending_reason:null,next_check:null},'Task marked done.',task.id)}/>;
  const showVisits=(visits:Visit[],detail=false)=><VisitRows visits={visits} client={byClient} person={person} open={id=>open(id,'Visits')} detail={detail}
    upload={client=>setEditor({kind:'file',client})} reschedule={(client,visit)=>setEditor({kind:'visit',client,visit})}
    cancel={(client,visit)=>setEditor({kind:'cancel',client,visit})}
    reconcile={id=>void act({op:'reconcile',id},'Teamup refresh requested. Review the latest visit details before editing again.',id)}
    retry={id=>void act({op:'retry_visit',id},'Teamup retry requested.',id)}
    teamupUrl={teamupUrl} teamupCalendar={teamupCalendar} isEngineer={isEngineer} canManage={canManageLegacy} demo={demo} busy={busy}/>;
  const filterControls=<div className="filters">
    <Field title="Stage"><select value={stage} onChange={event=>setStage(event.target.value)}><option value="">All stages</option>{projectStages.map(item=><option key={item}>{item}</option>)}</select></Field>
    <Field title="Assigned to"><select value={owner} onChange={event=>setOwner(event.target.value)}><option value="">Everyone</option>{data.employees.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
  </div>;
  const stats=[
    {label:'Active projects',total:activeProjects.length,target:'Pipeline',icon:Columns3,color:'blue'},
    {label:'Visits today',total:todayVisits.length,target:'Visits',icon:CalendarDays,color:'teal'},
    {label:'My overdue tasks',total:overdue.length,target:'My Tasks',icon:ClipboardList,color:'amber'},
    ...(!isEngineer?[{label:'Inquiries to review',total:pending.length,target:'Inbox Review',icon:Inbox,color:'violet'} as const]:[])
  ] as const;
  const clientTabs:ClientTab[]=['Progress','Overview','Visits','Assessments','Tasks','Files','Activity'];
  const labels:Record<Editor['kind'],string>={intake:editor?.kind==='intake' && editor.review?'Review inquiry':'New inquiry',client:'Edit client',
    task:editor?.kind==='task' && editor.task?'Update task':'Add task','pick-task':'Choose a client','pick-visit':'Choose a client',visit:editor?.kind==='visit' && editor.visit?'Edit visit':'Schedule visit',
    cancel:'Cancel visit',file:isEngineer?'Upload photos':'Upload file',proposal:'Proposal',employee:'Approve employee','employee-team':'Change team'};
  return <div className="shell" data-sidebar-collapsed={sidebarCollapsed}>
    <a className="skip-link" href="#main-content">Skip to content</a>
    <aside className="sidebar">
      <div className="sidebar-head">
        <Brand compact/>
        <button className="sidebar-toggle icon-button" type="button" aria-expanded={!sidebarCollapsed} aria-controls="desktop-workspace-nav"
          aria-label={sidebarCollapsed?'Expand sidebar':'Collapse sidebar'} title={sidebarCollapsed?'Expand sidebar':'Collapse sidebar'}
          onClick={()=>setSidebarCollapsed(!sidebarCollapsed)}>
          {sidebarCollapsed?<PanelLeftOpen size={19} aria-hidden="true"/>:<PanelLeftClose size={19} aria-hidden="true"/>}
        </button>
      </div>
      <div id="desktop-workspace-nav">{nav}</div>
      <div className="sidebar-footer">Panay &amp; Guimaras</div>
    </aside>
    <div className="workspace">
      <header className="topbar">
        <button className="icon-button mobile-menu" aria-label="Open navigation" onClick={()=>setNavOpen(true)}><Menu size={21}/></button>
        <div className="mobile-brand"><Brand compact/></div>
        <form role="search" className="global-search" onSubmit={event=>{event.preventDefault();setStage('');setOwner('');navigate('Clients');}}>
          <Search size={18} aria-hidden/><input type="search" aria-label="Search clients by ID, name or location" placeholder="Search ISB, ASB, name or location" value={query}
            onChange={event=>{setQuery(event.target.value);setStage('');setOwner('');navigate('Clients');}}/>
        </form>
        {!isEngineer && <button className="primary header-action" onClick={()=>setEditor({kind:'intake'})}><Plus size={18}/>New inquiry</button>}
        {isEngineer && <button className="primary header-action" onClick={()=>navigate('Visits')}><CalendarDays size={17}/>My visits</button>}
        <details className="account" data-team={employee.team ?? undefined}><summary aria-label="Employee account"><span className="avatar">{employee.name.split(' ').slice(0,2).map(word=>word[0]).join('')}</span>
          <span className="account-name"><strong>{employee.name}</strong><small>{employee.role}</small></span><ChevronDown size={14}/></summary>
          <div className="account-menu"><strong>{employee.name}</strong><small>{employee.email}</small>
            {employee.team && <small className="account-team">{employee.team} team</small>}
            <button className="text-link" disabled={refreshing} onClick={()=>void refresh()}><RefreshCw size={15}/>{refreshing?'Refreshing…':'Refresh workspace'}</button>
            {isAdmin && <button className="text-link" onClick={event=>{
              event.currentTarget.closest('details')?.removeAttribute('open');
              navigate('Settings');
            }}><Settings size={15}/>Teamup connections</button>}
            <button className="text-link" onClick={()=>void signOut()}><LogOut size={15}/>Sign out</button>
          </div>
        </details>
      </header>
      <main className="content" id="main-content" ref={workspaceContent}>
        {demo && <div className="demo-strip"><strong>Demo workspace</strong><span>Sample records · AI extraction, Teamup and storage are simulated</span></div>}
        {notice && <div className={'notice status '+(notice.error?'error':'')} role={notice.error?'alert':'status'}>{notice.message}
          <button className="text-link" onClick={()=>setNotice(undefined)}>Dismiss</button></div>}
        {current ? <>
          <div className="page-head"><div>
            <button className="text-link back-link" onClick={closeClient}><ArrowLeft size={15}/>Back to {screen}</button>
            <div className="client-heading"><h1>{current.name}</h1><span className="isb id-chip client-id-chip" style={clientColorStyle(current.isb)}>{current.isb}</span></div>
            <p>{current.address || 'Site address pending'}</p></div>
            {!isEngineer && <button onClick={()=>setEditor({kind:'client',client:current})}>Edit client</button>}
          </div>
          <section className="client-summary panel" aria-label="Client summary">
            <div><small>Stage</small><Stage stage={current.stage}/></div><div><small>Assigned to</small><strong>{person(current.owner)}</strong></div>
            <div className="grow"><small>Next action</small><strong>{current.next_action || 'No next action set'}</strong></div>
          </section>
          <div className="actions client-actions">
            {browserPhone ? <BrowserCall key={current.id} id={current.id} name={current.name} phone={browserPhone}/> :
              callHref && <a className="button-link" href={callHref}><Phone size={16} aria-hidden="true"/>Call client</a>}
            {!isEngineer && <><button className="primary" onClick={()=>setEditor({kind:'task',client:current})}><Plus size={16}/>Add task</button>
              {tab!=='Visits' && <button onClick={()=>canManageLegacy?setEditor({kind:'visit',client:current}):setTab('Visits')}><CalendarDays size={16}/>Schedule visit</button>}</>}
            <button className={isEngineer?'primary':''} onClick={()=>setEditor({kind:'file',client:current})}>{isEngineer?<Camera size={16}/>:<FolderOpen size={16}/>} {isEngineer?'Upload photos':'Upload file'}</button>
          </div>
          <ClientTeamupDetails key={'teamup-'+current.id}
            visits={currentVisits.filter(visit=>!legacyVisitIds.has(visit.id))} open={openTeamupEvent}/>
          <nav className="client-tabs" aria-label="Client sections">{clientTabs.map(item=><button key={item} aria-current={tab===item?'page':undefined} onClick={()=>setTab(item)}>{item}</button>)}</nav>
          <div className="client-tab-content" ref={clientTabContent}>
          {tab==='Assessments' && <ClientAssessments key={current.id} clientId={current.id} admin={employee.role==='Admin'}/>}
          {tab==='Progress' && <ClientProgress key={current.id+':'+current.stage} isb={current.isb} stage={current.stage} visits={currentVisits}
            client={current} canEdit={!isEngineer} onSave={()=>done('Project progress saved.')}
            employees={data.employees} assessmentVisits={data.visits.filter(visit=>visit.client_id===current.id)}
            onAssessmentSave={()=>done('Site assessment assignment saved.')} openNetMetering={()=>{
              navigate('Net Metering');setNetMeteringClient(current.id);
            }} openQuotation={()=>{navigate('Quotations');setQuotationClient(current.id);}}/>}
          {tab==='Overview' && <div className="two-columns">
            <Section title="Contact and site"><dl className="details-list"><dt>Contact</dt><dd>{current.contact || '—'}</dd><dt>Site address</dt><dd>{current.address || '—'}</dd>
              <dt>Product interest</dt><dd>{current.interest || '—'}</dd><dt>Next action</dt><dd>{current.next_action || '—'}</dd></dl></Section>
            <Section title="Recent activity" action={<button className="text-link" onClick={()=>setTab('Activity')}>View activity <ArrowRight size={15}/></button>}>
              <ActivityRows items={data.activity.filter(item=>item.client_id===current.id).slice(0,4)} client={byClient} employees={data.employees}/></Section>
            <Section title="Quotations and proposals" action={!isEngineer && <button className="compact" onClick={()=>{
              navigate('Quotations');setQuotationClient(current.id);
            }}><Plus size={15}/>Create quotation</button>}>
              {data.proposals.some(item=>item.client_id===current.id)?<ul className="record-list">{data.proposals.filter(item=>item.client_id===current.id).map(item=><li className="record" key={item.id}>
                <div className="grow"><strong>{item.title}</strong><p className="record-meta">{item.status}{item.amount!==null?' · '+currency.format(item.amount):''}</p>{item.notes && <p>{item.notes}</p>}</div>
                {!isEngineer && <button className="text-link" onClick={()=>setEditor({kind:'proposal',client:current,proposal:item})}>Edit</button>}
              </li>)}</ul>:<Empty>No proposals yet.</Empty>}</Section>
            {!isEngineer && <Section title="Linked inquiries">
              {data.inquiries.some(item=>item.client_id===current.id)?<ul className="record-list">{data.inquiries.filter(item=>item.client_id===current.id).map(item=><li className="record" key={item.id}>
                <div className="grow"><strong>{item.source}</strong><p className="record-meta">{dateLabel(item.created_at)} · {item.draft.name}</p>
                  {item.draft.notes && <p>{item.draft.notes}</p>}
                  {item.draft.proposed_visit && <p className="record-meta">Suggested visit {item.draft.proposed_visit}</p>}
                  {item.raw_text && <details><summary>View message</summary><p className="raw-text">{item.raw_text}</p></details>}</div>
              </li>)}</ul>:<Empty>No inquiries linked.</Empty>}</Section>}
          </div>}
          {tab==='Tasks' && <Section title="Client tasks">{showTasks(data.tasks.filter(item=>item.client_id===current.id),false)}</Section>}
          {tab==='Visits' && <>{currentVisits.some(visit=>visit.inferred) && <Section title="Visits matched by client ID">
            <DirectoryVisits visits={currentVisits.filter(visit=>visit.inferred)} open={openTeamupEvent}/></Section>}
            <CalendarWorkspace key={current.id} clients={data.clients} client={current} onChange={()=>void refresh()} legacy={mirrored=>
            <Section title="Teamup visits" action={canManageLegacy &&
              <button className="compact" onClick={()=>setEditor({kind:'visit',client:current})}><CalendarDays size={16}/>Schedule visit</button>}>
              {showVisits(data.visits.filter(item=>item.client_id===current.id && !mirrored.includes(item.id)),true)}
            </Section>}/></>}
          {tab==='Files' && <Section key={'files-'+current.id} title="Client files">
            {!demo && <ClientDriveStatus clientId={current.id} admin={isAdmin}/>}
            {!!currentFiles.length && <FileRows files={currentFiles} person={person}/>}
            <ClientAssessmentFiles clientId={current.id} hasOtherFiles={!!currentFiles.length}/>
          </Section>}
          {tab==='Activity' && <Section title="Client activity"><ActivityRows items={data.activity.filter(item=>item.client_id===current.id)} client={byClient} employees={data.employees}/></Section>}
          </div>
        </>:imported ? <>
          <div className="page-head"><div>
            <button className="text-link back-link" onClick={closeClient}><ArrowLeft size={15}/>Back to Clients</button>
            <div className="client-heading"><h1>{imported.name || 'Client name pending'}</h1><span className="isb id-chip client-id-chip" style={clientColorStyle(imported.isb)}>{imported.isb}</span></div>
            <p>{cityOf(imported.address)}</p>
          </div></div>
          <section className="client-summary panel" aria-label="Client summary">
            <div><small>Assigned to</small><strong>Unassigned</strong></div>
            <div className="grow"><small>Next action</small><strong>{nextAction(imported)}</strong></div>
          </section>
          <ClientTeamupDetails key={'teamup-'+imported.isb} visits={imported.visits} open={openTeamupEvent} onFollowUp={setImportedFollowUp}/>
          <nav className="client-tabs" aria-label="Client sections">{(['Progress','Visits','Tasks','Files'] as const).map(item=>
            <button key={item} aria-current={tab===item?'page':undefined} onClick={()=>setTab(item)}>{item}</button>)}</nav>
          <div className="client-tab-content" ref={clientTabContent}>
          {tab==='Progress' && <ClientProgress key={imported.isb} isb={imported.isb} stage={null} visits={imported.visits} canEdit={false} onSave={refresh} followUp={importedFollowUp}
            importedProject={isEngineer?undefined:{name:imported.name,onStart:async id=>{
              await done('Project tracking started.');
              open(id,'Progress');
            }}}/>}
          {tab==='Visits' && <Section title="Teamup visits"><DirectoryVisits visits={imported.visits} open={openTeamupEvent}/></Section>}
          {tab==='Tasks' && <Section title="Client tasks"><Empty>No client tasks yet.</Empty></Section>}
          {tab==='Files' && <Section title="Client files"><FileRows files={data.files.filter(file=>!file.client_id && file.calendar_event_id && imported.visits.some(visit=>visit.id===file.calendar_event_id))} person={person}/></Section>}
          </div>
        </>:<>
          <header className="page-head"><div><h1 id={screen==='Clients'?'clients-heading':undefined} tabIndex={screen==='Clients'?-1:undefined}>{screen}</h1><p>{
            screen==='Dashboard'?dateLabel(today)+' · Philippine time':screen==='Pipeline'?'Track client projects from inquiry to final turnover.':
            screen==='Analytics'?'CRM and Teamup reporting · Philippine time':
            screen==='Inbox Review'?'Review inquiries and match them to client records.':screen==='Clients'?'Browse clients and imported calendar records.':
            screen==='Conversations'?'Facebook, Instagram, and WhatsApp business messages.':
            screen==='Quotations'?'Calculate package costs and generate a quotation draft.':
            screen==='Net Metering'?'Track applications, collect client paperwork, and coordinate team handoffs.':
            screen==='My Tasks'?'Work assigned to '+employee.name+'.':screen==='Visits'?'Visit agenda · Philippine time':
            screen==='Calendars'?'Teamup calendars · Philippine time':'Manage employee access and integration jobs.'
          }</p></div>{screen==='My Tasks' && !isEngineer && <button className="primary" onClick={()=>setEditor({kind:'pick-task'})}><Plus size={16}/>Assign task</button>}
            {screen==='Visits' && !isEngineer && <button className="primary" onClick={()=>scheduleVisit(selectedDay)}><Plus size={16}/>Schedule visit</button>}
            {screen==='Calendars' && <button onClick={()=>isAdmin?navigate('Settings'):setCalendarAccessOpen(true)}>
              <Settings size={16}/>Teamup connections
            </button>}</header>
          {screen==='Conversations' && canUseConversations && <ConversationsWorkspace clients={data.clients} employees={data.employees} demo={demo}
            createInquiry={isEngineer?undefined:seed=>setEditor({kind:'intake',seed})}/>}
          {screen==='Analytics' && !isEngineer && <AnalyticsWorkspace data={data} directory={directory} directoryError={directoryError} today={today} refreshVersion={directoryVersion}/>}
          {screen==='Quotations' && <QuotationWorkspace key={quotationClient ?? 'quotes'} clients={directory?.cards} directoryError={directoryError}
            initialClient={quotationClient ? byClient(quotationClient) : undefined} canSave={!isEngineer} onSave={refresh}/>}
          {screen==='Net Metering' && <NetMeteringWorkspace key={netMeteringClient ?? 'board'} clients={data.clients} employees={data.employees}
            files={data.files} canAssign={!isEngineer} initialClient={netMeteringClient} openClient={id=>{
              setNetMeteringClient(undefined);open(id,'Progress');
            }} onWorkspaceChange={refresh}/>}
          {screen==='Dashboard' && <>
            <div className="metrics" role="group" aria-label="Dashboard totals">
              {stats.map(({label,total,target,icon:Icon,color})=><button className={'metric dashboard-'+color} key={label} onClick={()=>{
                if(target==='Visits'){setDay(today);setMonth(today.slice(0,7));}navigate(target);
              }}>
                <span className="metric-top" aria-hidden="true"><span className="metric-icon"><Icon size={20}/></span><ArrowRight className="metric-arrow" size={16}/></span>
                <span className="metric-label">{label}<strong>{total}</strong></span>
              </button>)}
            </div>
            <section aria-labelledby="next-actions"><div className="section-title"><h2 id="next-actions">Next actions</h2></div>
              <div className="two-columns dashboard-panels">
                <Section title="Work due" className="dashboard-panel dashboard-amber" icon={<ClipboardList size={18} aria-hidden="true"/>} action={<button className="text-link" onClick={()=>navigate('My Tasks')}>My tasks <ArrowRight size={15}/></button>}>
                  {overdue.length || dueToday.length?showTasks([...overdue,...dueToday].slice(0,4)):<Empty>No work due today.</Empty>}</Section>
                <Section title="Today’s visits" className="dashboard-panel dashboard-teal" icon={<CalendarDays size={18} aria-hidden="true"/>} action={<button className="text-link" onClick={()=>{setDay(today);setMonth(today.slice(0,7));navigate('Visits');}}>View agenda <ArrowRight size={15}/></button>}>{showVisits(todayVisits)}</Section>
              </div>
            </section>
            <div className="two-columns dashboard-panels dashboard-follow-ups">
              {!isEngineer && <Section title="Inquiries waiting for review" className="dashboard-panel dashboard-violet" icon={<Inbox size={18} aria-hidden="true"/>} action={<button className="text-link" onClick={()=>navigate('Inbox Review')}>Inbox review <ArrowRight size={15}/></button>}>
                {pending.length?<ul className="record-list">{pending.slice(0,4).map(item=><li className="record" key={item.id}><div className="grow"><strong>{item.draft.name || 'Unnamed inquiry'}</strong><p className="record-meta">{item.source} · {dateLabel(item.created_at)}</p></div>
                  <button className="compact" onClick={()=>setEditor({kind:'intake',review:item})}>Review inquiry</button></li>)}</ul>:<Empty>No inquiries waiting for review.</Empty>}
              </Section>}
              <InstallationReminders key={employee.id} open={openTeamupEvent} refreshVersion={directoryVersion}/>
            </div>
            <Section title="Recent activity" className="dashboard-panel" icon={<History size={18} aria-hidden="true"/>}><ActivityRows items={data.activity.slice(0,6)} client={byClient} employees={data.employees} open={open}/></Section>
          </>}
          {screen==='Pipeline' && <>
            <div className="filter-bar">{filterControls}<div className="view-switch" aria-label="Pipeline view">
              <button aria-pressed={view==='Board'} onClick={()=>setView('Board')}><Columns3 size={16}/>Board</button>
              <button aria-pressed={view==='List'} onClick={()=>setView('List')}><List size={16}/>List</button>
            </div></div>
            {view==='Board'?<div className="pipeline-board" aria-label="Project pipeline" tabIndex={0}>{projectStages.filter(item=>!stage || stage===item).map(item=>{
              const cards=filtered.filter(card=>projectStage(card.stage)===item);
              return <section className="pipeline-column" aria-label={item} key={item}><header><Stage stage={item}/><span>{cards.length}</span></header>
                {cards.map(card=><article className="lead-card" key={card.id}><small className="isb">{card.isb}</small>
                  <button className="record-title" onClick={()=>open(card.id,'Progress')}>{card.name}</button>
                  <p className="record-meta">{cityOf(card.address)}</p><p className="record-meta">{person(card.owner)}</p><p className="lead-next">{card.next_action || 'No next action set'}</p>
                </article>)}{!cards.length && <p className="column-empty">No projects</p>}</section>;
            })}</div>:<Section title="Pipeline list"><ClientList clients={filtered} open={id=>open(id,'Progress')} person={person}/></Section>}
          </>}
          {screen==='Clients' && <>
            <div className="filter-bar directory-filters"><div className="filters">
              <Field title="Stage"><select value={directoryStage} onChange={event=>setDirectoryStage(event.target.value)}>
                <option value="all">All stages</option><option value="active">Active</option>
                {projectStages.map(item=><option key={item}>{item}</option>)}
                <option value="no-stage">No stage</option>
              </select></Field>
              <Field title="Calendar"><select value={directoryCalendar} onChange={event=>setDirectoryCalendar(event.target.value)}>
                <option value="">All calendars</option>{directory?.calendars.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
              </select></Field>
              <Field title="Assigned to"><select value={directoryOwner} onChange={event=>setDirectoryOwner(event.target.value)}>
                <option value="">Everyone</option><option value="unassigned">Unassigned</option>
                {data.employees.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
              </select></Field>
            </div><div className="actions">
              {directoryFiltered && <button className="compact" onClick={clearDirectoryFilters}>Clear filters</button>}
              {directory && <span className="muted" role="status">
                {directoryResults.length}{directoryFiltered?' of '+directory.cards.length:''} {directory.cards.length===1?'client':'clients'}
              </span>}
            </div></div>
            <DirectoryStageLegend stage={directoryStage} onChange={setDirectoryStage}/>
            {directoryError?<p className="notice error" role="alert">{directoryError}</p>:!directory?<p className="muted" role="status">Loading clients…</p>:
              <DirectoryCards cards={directoryResults} person={person} filtered={directoryFiltered} open={card=>{
                if(card.id) open(card.id,'Progress');
                else {setSelectedIsb(card.isb.toLowerCase());setTab('Progress');window.scrollTo(0,0);}
              }}/>}
            <DirectoryBackToTop/>
          </>}
          {screen==='Inbox Review' && <Section title="Awaiting a client match">
            {pending.length?<ul className="record-list">{pending.map(item=><li className="record" key={item.id}><div className="grow"><strong>{item.draft.name || 'Unnamed inquiry'}</strong>
              <p className="record-meta">{item.source} · {dateLabel(item.created_at)}</p>{item.draft.notes && <p>{item.draft.notes}</p>}</div>
              <button className="compact" onClick={()=>setEditor({kind:'intake',review:item})}>Review inquiry</button></li>)}</ul>:<Empty>No inquiries awaiting a client match.</Empty>}
          </Section>}
          {screen==='My Tasks' && <div className="two-columns task-groups">{Object.entries(taskGroups).map(([label,tasks])=>
            <Section key={label} title={label} action={<span className="count">{tasks.length}</span>}>{showTasks(tasks)}</Section>)}</div>}
          {screen==='Visits' && <>
            <div className="filter-bar"><div className="filters"><Field title="Visit date"><input type="date" value={day} onChange={event=>{
              const value=event.target.value;setDay(value);if(value)setMonth(value.slice(0,7));
            }}/></Field>
              {!isEngineer && <Field title="Engineer"><select value={engineer} onChange={event=>setEngineer(event.target.value)}><option value="">All engineers</option>
                {data.employees.filter(item=>item.role==='Engineer').map(item=><option value={item.id} key={item.id}>{item.name}</option>)}</select></Field>}</div>
              <div className="actions">
                <div className="view-switch" aria-label="Visits view">
                  <button aria-pressed={visitView==='Month'} onClick={()=>setVisitView('Month')}><CalendarDays size={16}/>Month</button>
                  <button aria-pressed={visitView==='Agenda'} onClick={()=>setVisitView('Agenda')}><List size={16}/>Agenda</button>
                </div>
                <button className="compact" onClick={()=>{setDay(today);setMonth(today.slice(0,7));}}>Today</button>
                <button className="text-link" onClick={()=>{setDay('');setEngineer('');setMonth(today.slice(0,7));}}>Clear filters</button>
              </div></div>
            {visitView==='Month' ? <>
              <MonthCalendar month={month} selectedDay={selectedDay} today={today} visits={monthVisits} client={byClient}
                onMonth={setMonth} onSelect={setDay} onSchedule={isEngineer?undefined:scheduleVisit}/>
              <Section title={(selectedDay===today?'Today · ':'')+dateLabel(selectedDay+'T12:00:00+08:00')}
                action={canManageLegacy && <button className="compact" onClick={()=>scheduleVisit(selectedDay)}><Plus size={15}/>Schedule visit</button>}>
                {showVisits(selectedVisits)}
              </Section>
            </> : (agendaDays.length?agendaDays.map(date=><Section title={date===today?'Today · '+dateLabel(date):dateLabel(date)} key={date}>
              {showVisits(agenda.filter(visit=>dayOf(visit.starts_at)===date))}</Section>):<Section title="Visit agenda"><Empty>No visits match these filters.</Empty></Section>)}
          </>}
          {screen==='Calendars' && <CalendarWorkspace clients={data.clients} sharedEvent={sharedEvent} initialVisitDay={calendarVisitDay} preferenceKey={preferenceScope && preferenceScope+':calendars'}
            onOpenShared={()=>setSharedEvent(undefined)} onChange={()=>void refresh()}/>}
          {screen==='Settings' && isAdmin && <>
            <CalendarSetup/>
            <Section title="Employees" action={<button className="primary compact" onClick={()=>setEditor({kind:'employee'})}><Plus size={16}/>Approve employee</button>}>
              {[...employeeTeams,null].map(team=>{
                const members=data.employees.filter(item=>(item.team ?? null)===team);
                if (!team && !members.length) return null;
                return <div className="employee-team" key={team ?? 'unassigned'} data-team={team ?? 'Unassigned'}>
                  <h3>{team ? team+' team' : 'Unassigned'}</h3>
                  {members.length ? <ul className="record-list">{members.map(item=><li className="record" key={item.id}>
                    <div className="grow"><strong>{item.name}</strong><p className="record-meta">{item.email} · {item.role} · {item.active?'Active':'Inactive'}{item.field_engineer?' · Field assignments enabled':''}</p></div>
                    <div className="actions">
                      <button className="compact" aria-label={(item.team?'Change':'Assign')+' team for '+item.name}
                        onClick={()=>setEditor({kind:'employee-team',person:item})}>{item.team?'Change team':'Assign team'}</button>
                      {item.active && item.role!=='Engineer' && <button className="compact" disabled={busy===item.id}
                        aria-label={(item.field_engineer?'Disable':'Enable')+' field assignments for '+item.name}
                        onClick={()=>void act({op:'field_engineer',id:item.id,enabled:!item.field_engineer},'Field assignment access updated.',item.id)}>
                        {item.field_engineer?'Disable field assignments':'Enable field assignments'}</button>}
                      {item.id!==employee.id && <button className="compact" onClick={()=>void act({op:'employee',id:item.id,active:!item.active})}>{item.active?'Deactivate':'Reactivate'}</button>}
                    </div>
                  </li>)}</ul> : <Empty>No employees assigned.</Empty>}
                </div>;
              })}
            </Section>
            <Section title="Integration jobs">{data.jobs.length?<ul className="record-list">{data.jobs.map(item=><li key={item.id} className="record"><div className="grow"><strong>{item.kind} · {item.state}</strong>
              <p className="record-meta">{item.attempts} attempts</p>{item.error && <p className="error">{item.error}</p>}</div>
              {item.state==='Error' && !item.kind.startsWith('calendar-') && (item.error?.startsWith('Conflict:')?<button className="compact" onClick={()=>void act({op:'reconcile',id:item.resource_id})}>Reload from Teamup</button>:
                <button className="compact" onClick={()=>void act({op:'retry',id:item.id})}>Retry</button>)}</li>)}</ul>:<Empty>No jobs waiting for attention.</Empty>}</Section>
          </>}
        </>}
      </main>
    </div>
    {navOpen && <Dialog title="Workspace menu" kind="navigation" close={()=>setNavOpen(false)}>{nav}</Dialog>}
    {calendarAccessOpen && <Dialog title="Teamup connections" close={()=>setCalendarAccessOpen(false)}>
      <p>Only a CRM Admin can configure calendar connections. Your account role is {employee.role}.</p>
      {demo && <>
        <p>Sign in as <strong>admin@example.test</strong> with the demo password <strong>{demoPassword}</strong>.</p>
        <button onClick={()=>{setCalendarAccessOpen(false);void signOut();}}>Sign out</button>
      </>}
    </Dialog>}
    {editor && <Dialog title={labels[editor.kind]} kind={editor.kind==='intake'?'intake':'editor'} close={()=>setEditor(undefined)}>
      {editor.kind==='intake' && <IntakeForm demo={demo} clients={data.clients} directoryCards={directory?.cards} inquiries={data.inquiries} review={editor.review} seed={editor.seed} files={data.files} onSave={async inquiry=>{
        if(inquiry.client_id) open(inquiry.client_id);else navigate('Inbox Review');
        await done(inquiry.client_id?'Inquiry linked to client.':'Inquiry saved for review.');
      }}/>}
      {editor.kind==='client' && <ClientForm client={editor.client} employees={data.employees} done={done}/>}
      {editor.kind==='task' && <TaskForm client={editor.client} employees={data.employees} task={editor.task} done={done}/>}
      {(editor.kind==='pick-task' || editor.kind==='pick-visit') && <RecordForm label="Continue" submit={async form=>{
        const card=byClient(String(form.get('client')));
        if(card) setEditor(editor.kind==='pick-task'?{kind:'task',client:card}:{kind:'visit',client:card,day:'day' in editor?editor.day:undefined});
      }}>
        <Field title="Client" wide><select name="client" required defaultValue=""><option value="">Select a client</option>
          {data.clients.map(card=><option value={card.id} key={card.id}>{card.isb} · {card.name}</option>)}</select></Field></RecordForm>}
      {editor.kind==='visit' && <VisitForm client={editor.client} employees={data.employees} visit={editor.visit} defaultDay={editor.day} calendars={calendars} done={async()=>{setTab('Visits');await done('Visit saved. Check its Teamup status in Visits.');}}/>}
      {editor.kind==='file' && <FileForm client={editor.client} photos={isEngineer} done={async()=>{open(editor.client.id,'Files');await done('File available in CRM.');}}/>}
      {editor.kind==='proposal' && <ProposalForm client={editor.client} proposal={editor.proposal} done={done}/>}
      {editor.kind==='employee' && <EmployeeForm done={done} demo={demo}/>}
      {editor.kind==='employee-team' && <RecordForm label="Save team" submit={async form=>{
        await write({op:'employee_team',id:editor.person.id,team:form.get('team')});
        await done('Employee team updated.');
      }}>
        <p className="wide">{editor.person.name}</p>
        <EmployeeTeamField team={editor.person.team}/>
      </RecordForm>}
      {editor.kind==='cancel' && <RecordForm label="Cancel visit" submit={async form=>{
        await write({op:'cancel_visit',id:editor.visit.id,client_id:editor.client.id,confirmed:form.get('confirm')==='on',expected_revision:editor.visit.revision});await done('Visit cancellation saved.');
      }}><p className="wide">{editor.client.name} · {dateLabel(editor.visit.starts_at)}</p>
        <label className="checkbox wide"><input name="confirm" type="checkbox" required/>{editor.visit.teamup_id?'Cancel this visit in the CRM and remove its Teamup event.':'Cancel this visit in the CRM.'}</label></RecordForm>}
    </Dialog>}
    <ChatWidget key={employee.id}/>
  </div>;
}
