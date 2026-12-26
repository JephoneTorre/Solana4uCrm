'use client';

import {useEffect,useId,useState,type CSSProperties} from 'react';
import {ArrowUp,ArrowUpRight,CalendarDays,Check,ChevronDown,ChevronUp,CircleCheck,Clock3,Ellipsis,ListChecks,MapPin,UserRound} from 'lucide-react';
import type {CalendarPopup} from '../lib/calendar-model';
import {appointmentTime,isUpcoming,nextVisit,progressSteps,type DirectoryCard,type DirectoryVisit,type Milestone} from '../lib/client-directory';
import {importedProjectStages,localVisit,projectStage,projectStages,type Client,type Employee,type ProjectStage,type Visit} from '../lib/model';
import type {NetMeteringApplication} from '../lib/net-metering';
import type {ProjectWorkflowAction} from '../lib/validation';
import {CalendarEventAttachments,CalendarEventInformation,CalendarEventSummary,type TeamupFollowUp} from './calendar-event-dialog';
import {api,Field,RecordForm} from './forms';
import {cityOf,dateLabel,Empty,Section,Stage,timeLabel} from './workspace-ui';

const momentDate=new Intl.DateTimeFormat('en-PH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Manila'});
const showDate=(value:string)=>value.length===10?dateLabel(value):momentDate.format(new Date(value));
const appointmentLabel=(visit:DirectoryVisit)=>visit.all_day?dateLabel(visit.start)+' · All day':showDate(visit.start);
const cardName=(card:DirectoryCard)=>card.name || 'Client name pending';
export const nextAction=(card:DirectoryCard)=>card.next_action || (card.id?'No next action set':'Review client details');
const clientHues=[215,150,32,272,187,340,88,239,10,300,170,52];

export function clientColorStyle(isb:string):CSSProperties {
  let hash=0;
  const normalized=isb.toUpperCase().replace(/[\s_-]+/g,'');
  for (const character of normalized) hash=(Math.imul(31,hash)+character.charCodeAt(0))>>>0;
  return {'--client-hue':clientHues[hash%clientHues.length]} as CSSProperties;
}

export function DirectoryStageLegend({stage,onChange}:{stage:string;onChange:(stage:string)=>void}) {
  return <fieldset className="directory-stage-legend">
    <legend>Stage legend</legend>
    <div className="directory-stage-options">
      {[...projectStages,'No stage'].map(label=>{
        const value=label==='No stage'?'no-stage':label;
        const selected=stage===value;
        return <button key={value} type="button" className="compact directory-stage-filter" data-stage={label}
          aria-pressed={selected} onClick={()=>onChange(selected?'all':value)}>{label}</button>;
      })}
    </div>
  </fieldset>;
}

export function DirectoryCards({cards,person,open,filtered}:{cards:DirectoryCard[];person:(id:string|null)=>string;open:(card:DirectoryCard)=>void;filtered:boolean}) {
  if (!cards.length) return <div className="panel directory-empty"><Empty>
    {filtered?'No clients match these filters.':'No clients are available in your CRM records or imported calendars.'}
  </Empty></div>;
  return <ul className="directory-grid" aria-label="Client records">{cards.map(card=>{
    const upcoming=nextVisit(card.visits);
    return <li key={card.isb.toLowerCase()} className="directory-card"
      data-stage={card.stage ? projectStage(card.stage) : undefined} style={clientColorStyle(card.isb)}>
      <div className="directory-card-top"><span className="isb id-chip client-id-chip">{card.isb}</span>
        {card.stage ? <Stage stage={card.stage}/> : <span className="badge neutral">No stage</span>}</div>
      <h2><button className="record-title directory-open" onClick={()=>open(card)}>{cardName(card)}<ArrowUpRight size={17} aria-hidden/></button></h2>
      <div className="directory-meta"><span><MapPin size={15} aria-hidden/>{cityOf(card.address)}</span><span><UserRound size={15} aria-hidden/>{person(card.owner)}</span></div>
      {card.id && <div className="directory-action"><small>Next action</small><strong>{nextAction(card)}</strong></div>}
      {(upcoming || card.id) && <div className="directory-visit"><CalendarDays size={16} aria-hidden/><span>{upcoming?<><small>Next confirmed visit</small><strong>{appointmentLabel(upcoming)}</strong></>:'No visit scheduled'}</span></div>}
    </li>;
  })}</ul>;
}

export function DirectoryBackToTop() {
  const [visible,setVisible]=useState(false);
  useEffect(()=>{
    const update=()=>setVisible(window.scrollY>500);
    update();
    window.addEventListener('scroll',update,{passive:true});
    return ()=>window.removeEventListener('scroll',update);
  },[]);

  if (!visible) return null;
  return <button className="directory-back-to-top" type="button" onClick={()=>{
    document.getElementById('clients-heading')?.focus({preventScroll:true});
    window.scrollTo({top:0,behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'});
  }}><ArrowUp size={17} aria-hidden="true"/>Back to top</button>;
}

export function DirectoryVisits({visits,open}:{visits:DirectoryVisit[];open?:(id:string)=>void}) {
  if (!visits.length) return <Empty>No visits to show.</Empty>;
  return <ul className="record-list">{visits.map(visit=><li className="record" key={visit.id}>
    <div className="grow">
      {open && visit.calendar_id?<button className="record-title" onClick={()=>open(visit.id)}>{visit.title || 'Teamup visit'}</button>:<strong>{visit.title || 'Teamup visit'}</strong>}
      <p className="record-meta"><time dateTime={visit.start}>{showDate(visit.start)}</time>{visit.all_day?' · All day':''}</p>
      {(visit.location || visit.employee) && <p className="record-meta">{[visit.employee,visit.location].filter(Boolean).join(' · ')}</p>}
    </div>
    <span className={'status-pill '+(isUpcoming(visit)?'visit-upcoming':'')}>{visit.cancelled?'Cancelled':isUpcoming(visit)?'Upcoming':'Past appointment'}</span>
  </li>)}</ul>;
}

export function ClientTeamupDetails({visits,open,onFollowUp}:{visits:DirectoryVisit[];open:(id:string)=>void;onFollowUp?:(followUp:TeamupFollowUp|null)=>void}) {
  const events=visits.filter(visit=>visit.calendar_id && visit.teamup_id)
    .sort((first,second)=>appointmentTime(second.start)-appointmentTime(first.start));
  const [selected,setSelected]=useState<string>();
  const [minimized,setMinimized]=useState(false);
  const [result,setResult]=useState<{id:string;popup?:CalendarPopup;error?:string}>();
  const bodyId=useId();
  const event=events.find(visit=>visit.id===selected) ?? events.find(visit=>!visit.cancelled) ?? events[0];
  const eventId=event?.id;
  useEffect(()=>{
    if (!eventId) return;
    const target=eventId;
    let active=true;
    let generation=0;
    async function load() {
      if (document.hidden) return;
      const request=++generation;
      try {
        const popup=await api<CalendarPopup>('calendars/event?id='+encodeURIComponent(target));
        if (active && request===generation) setResult({id:target,popup});
      } catch (error) {
        if (active && request===generation) setResult({id:target,error:(error as Error).message});
      }
    }
    void load();
    window.addEventListener('focus',load);
    const timer=window.setInterval(load,30000);
    return ()=>{active=false;window.removeEventListener('focus',load);window.clearInterval(timer);};
  },[eventId]);
  if (!event) return null;
  const active=result?.id===event.id?result:undefined;
  return <Section title="Teamup details" action={<div className="actions">
    <button type="button" className="text-link" onClick={()=>open(event.id)}>Open in Calendars <ArrowUpRight size={15}/></button>
    <button type="button" className="compact" aria-controls={bodyId} aria-expanded={!minimized} onClick={()=>setMinimized(value=>!value)}>
      {minimized?<ChevronDown size={16} aria-hidden="true"/>:<ChevronUp size={16} aria-hidden="true"/>}
      {minimized?'Expand':'Minimize'}
    </button>
  </div>}>
    <div id={bodyId} className="event-popup client-teamup-details" hidden={minimized}>
      <ol className="client-event-timeline" aria-label="Calendar events">
        {events.map(visit=><li key={visit.id}>
          <button type="button" aria-pressed={visit.id===event.id} onClick={()=>setSelected(visit.id)}>
            <time dateTime={visit.start}><strong>{dateLabel(visit.start)}</strong><span>{visit.all_day?'All day':timeLabel(visit.start)}</span></time>
            <span className="client-event-timeline-marker" aria-hidden="true">
              {visit.id===event.id && <CalendarDays size={15}/>}
            </span>
            <span className="client-event-timeline-content">
              <strong>{visit.title || 'Teamup event'}</strong>
              <small>{[visit.cancelled?'Cancelled':'',visit.employee,visit.location].filter(Boolean).join(' · ')}</small>
            </span>
          </button>
        </li>)}
      </ol>
      {active?.popup && active.popup.event.details.title!==event.title && <h3>{active.popup.event.details.title}</h3>}
      {active?.popup?<>
        <div className="event-overview"><CalendarEventSummary popup={active.popup} onFollowUp={onFollowUp}/></div>
        <CalendarEventInformation popup={active.popup}/>
        <CalendarEventAttachments popup={active.popup}/>
      </>:active?.error?<p className="error" role="alert">{active.error}</p>:<p className="muted" role="status">Loading Teamup event…</p>}
    </div>
  </Section>;
}

const projectActions:Partial<Record<ProjectStage,string>>={
  Inquiry:'Start site assessment','Site Assessment':'Start quotation and follow-up','Quotation and Follow-up':'Move to contract signing',
  'Contract Signing':'Start installation',Installation:'Record installation complete','System Turnover':'Record system turnover'
};

function SiteAssessmentAssignment({client,appointments,employees,editing,edit,onSave}:{
  client:Client;appointments:Visit[];employees:Employee[];editing:boolean;edit?:(editing:boolean)=>void;onSave:()=>Promise<void>;
}) {
  const scheduled=appointments.filter(visit=>visit.kind==='Site Assessment' && visit.status==='Scheduled');
  const assignment=scheduled.find(visit=>visit.calendar_ids.length===0);
  const visit=assignment ?? scheduled.find(visit=>appointmentTime(visit.ends_at)>Date.now());
  const engineer=employees.find(employee=>employee.id===visit?.engineer);
  const eligible=employees.filter(employee=>employee.active && (employee.role==='Engineer' || employee.field_engineer));
  return <div className="project-actions assessment-assignment">
    <div className="assessment-assignment-heading">
      <h3>Site assessment</h3>
      {!editing && edit && (!visit || assignment) && eligible.length>0 &&
        <button type="button" className="compact" onClick={()=>edit(true)}>{assignment?'Edit assessment assignment':'Assign site assessment'}</button>}
    </div>
    {editing ? <RecordForm label="Save assignment" disabled={!eligible.length} submit={async values=>{
      const update:ProjectWorkflowAction={op:'assign_assessment',client_id:client.id,
        engineer:String(values.get('engineer')),starts_at:String(values.get('start'))+':00+08:00',
        ends_at:String(values.get('end'))+':00+08:00',address:String(values.get('address')),
        expected_revision:assignment?.revision};
      await api('project-workflow',update);
      edit?.(false);
      await onSave();
    }}>
      <Field title="Assessment engineer" wide><select name="engineer" required defaultValue={assignment?.engineer ?? ''}>
        <option value="">Select an engineer</option>
        {eligible.map(employee=><option key={employee.id} value={employee.id}>{employee.name}</option>)}
      </select></Field>
      <Field title="Start · Manila time"><input type="datetime-local" name="start" required defaultValue={assignment && localVisit(assignment.starts_at)}/></Field>
      <Field title="End · Manila time"><input type="datetime-local" name="end" required defaultValue={assignment && localVisit(assignment.ends_at)}/></Field>
      <Field title="Site address" wide><input name="address" required maxLength={255} defaultValue={assignment?.address ?? client.address}/></Field>
      <p className="muted wide">The scheduled visit appears in My Assignments in the Solana mobile app.</p>
      <button className="text-link wide" type="button" onClick={()=>edit?.(false)}>Cancel</button>
    </RecordForm> : visit ? <dl className="assessment-assignment-details">
      <div><dt>Engineer</dt><dd>{engineer?.name ?? 'Unavailable'}</dd></div>
      <div><dt>Scheduled time</dt><dd><time dateTime={visit.starts_at}>{showDate(visit.starts_at)} PHT</time></dd></div>
    </dl> : <p className="muted">{eligible.length?'No engineer assigned.':'Enable field assignments in Settings → Employees to assign an engineer.'}</p>}
  </div>;
}

function StartImportedProject({isb,name,suggestFollowUp,onStart}:{isb:string;name:string;suggestFollowUp:boolean;onStart:(id:string)=>Promise<void>}) {
  const [editing,setEditing]=useState(false);
  const [stage,setStage]=useState<typeof importedProjectStages[number]>('Inquiry');
  const needsChoice=stage==='Installation' || stage==='System Turnover';
  return <div className="progress-setup">
    <div className="progress-setup-heading">
      <span className="progress-setup-icon"><ListChecks size={20} aria-hidden/></span>
      <div>
        <h3>{editing?'Set the current stage':suggestFollowUp?'Follow-up stage found in Teamup':'Tracking has not started'}</h3>
        <p>{editing?'Choose the stage that matches the work already done.':suggestFollowUp?'Start tracking to manage this project in the CRM.':'Set the current stage to begin tracking this client.'}</p>
      </div>
      {!editing && <button className="primary" type="button" onClick={()=>{setStage(suggestFollowUp?'Proposal':'Inquiry');setEditing(true);}}>Start project tracking</button>}
    </div>
    {editing && <RecordForm label="Save starting stage" submit={async values=>{
      const requested=needsChoice ? values.get('requested')==='yes' : stage==='Net Metering' ? true : null;
      const {id}=await api<{id:string}>('project-workflow/start-imported',{
        target_isb:isb,client_name:String(values.get('client_name') ?? ''),target_stage:stage,requested,
      });
      await onStart(id);
    }}>
      <Field title="Client name"><input name="client_name" defaultValue={name} required maxLength={200}/></Field>
      <Field title="Current project stage"><select value={stage} onChange={event=>setStage(event.target.value as typeof stage)}>
        {importedProjectStages.map(item=><option key={item} value={item}>{projectStage(item)}</option>)}
      </select></Field>
      {needsChoice && <Field title="Does the client want net metering?" wide><select name="requested" required defaultValue="">
        <option value="">Select an answer</option><option value="yes">Yes</option><option value="no">No</option>
      </select></Field>}
      <button className="text-link wide" type="button" onClick={()=>{setStage('Inquiry');setEditing(false);}}>Cancel</button>
    </RecordForm>}
  </div>;
}

export function ClientProgress({isb,stage,visits,client,canEdit,onSave,openNetMetering,openQuotation,employees=[],assessmentVisits=[],onAssessmentSave=onSave,importedProject,followUp}:{
  isb:string;stage:DirectoryCard['stage'];visits:DirectoryVisit[];client?:Client;canEdit:boolean;onSave:()=>Promise<void>;
  openNetMetering?:()=>void;openQuotation?:()=>void;employees?:Employee[];assessmentVisits?:Visit[];onAssessmentSave?:()=>Promise<void>;
  importedProject?:{name:string;onStart:(id:string)=>Promise<void>};
  followUp?:TeamupFollowUp|null;
}) {
  const [milestones,setMilestones]=useState<Milestone[]>();
  const [error,setError]=useState('');
  const [action,setAction]=useState<ProjectWorkflowAction['op']>();
  const [application,setApplication]=useState<NetMeteringApplication>();
  const clientId=client?.id;
  const requested=client?.net_metering_requested;
  useEffect(()=>{
    let active=true;
    let generation=0;
    async function load() {
      if (document.hidden) return;
      const request=++generation;
      try {
        const latest=await api<Milestone[]>('clients/progress?isb='+encodeURIComponent(isb));
        if (active && request===generation) {setMilestones(latest);setError('');}
      } catch (issue) {if (active && request===generation) {setMilestones(undefined);setError((issue as Error).message);}}
      if (requested && clientId) {
        try {
          const [latest]=await api<NetMeteringApplication[]>('net-metering?client_id='+encodeURIComponent(clientId));
          if (active && request===generation) setApplication(latest);
        } catch {if (active && request===generation) setApplication(undefined);}
      }
    }
    void load();
    window.addEventListener('focus',load);
    const timer=window.setInterval(load,15000);
    return ()=>{active=false;window.clearInterval(timer);window.removeEventListener('focus',load);};
  },[isb,stage,clientId,requested]);
  const fieldVisits:DirectoryVisit[]=assessmentVisits.filter(visit=>visit.calendar_ids.length===0 && visit.status==='Scheduled' &&
    !visits.some(appointment=>appointment.id===visit.id)).map(visit=>({
    id:visit.id,calendar_id:null,teamup_id:null,title:visit.kind,start:visit.starts_at,all_day:false,location:visit.address,
    employee:employees.find(employee=>employee.id===visit.engineer)?.name ?? '',cancelled:false,inferred:false,
  }));
  const upcoming=[...visits,...fieldVisits].filter(visit=>isUpcoming(visit)).sort((a,b)=>appointmentTime(a.start)-appointmentTime(b.start));
  const current=stage===null?null:projectStage(stage);
  const signing=current==='Contract Signing';
  const mayAdvance=canEdit || current==='Installation' || current==='System Turnover';
  const advanceLabel=current==='Net Metering' && application?.status==='Done'?'Restore project completion':current && projectActions[current];
  const recorded=milestones ?? [];
  const syncedFollowUp=stage===null && recorded.some(entry=>entry.source==='teamup' && entry.stage==='Proposal');
  const visibleFollowUp=stage===null && followUp && visits.some(visit=>visit.id===followUp.id && !visit.cancelled);
  const teamupFollowUp=syncedFollowUp || visibleFollowUp;
  const timeline:Milestone[]=visibleFollowUp && !syncedFollowUp ? [...recorded,{
    date:followUp.date,employee:null,stage:'Proposal',label:'Follow-up call in Teamup',note:null,visit_start:null,source:'teamup',
  }] : recorded;
  const steps=progressSteps(teamupFollowUp?'Proposal':stage,timeline,requested);
  const previous=steps.filter(step=>step.state==='complete').reverse();
  const mayGoBack=canEdit && previous.length>0;
  const mayClose=canEdit && requested==null && current!==null &&
    ['Inquiry','Site Assessment','Quotation and Follow-up','Contract Signing'].includes(current);
  const outstanding=application?.requirements.filter(item=>item.phase<=application.phase && item.status!=='Received').length ?? 0;
  const noReminder=application && !application.reminders.some(item=>item.phase===application.phase);
  const mayChangeChoice=requested!==true || (application?.phase===1 && application.status==='To prepare' &&
    !application.requirements.length && !application.reminders.length);
  return <div className="progress-layout">
    <Section title="Project progress">
      {importedProject && <StartImportedProject isb={isb} suggestFollowUp={!!teamupFollowUp} {...importedProject}/>}
      {client && canEdit && current==='Site Assessment' && <SiteAssessmentAssignment client={client} appointments={assessmentVisits}
        employees={employees} editing={action==='assign_assessment'}
        edit={!action || action==='assign_assessment'?editing=>setAction(editing?'assign_assessment':undefined):undefined} onSave={onAssessmentSave}/>}
      {client && action!=='assign_assessment' && <div className="project-actions">
        {signing || requested!=null ? <p><strong>Net metering</strong> · {requested==null?'Decision needed':requested?'Requested':'Standard project'}</p> : null}
        {current==='Net Metering' && application && <p>{application.status==='Done'?'Final net metering turnover was recorded.':application.utility_activated_at?'Utility activation confirmed. Final Net Metering Turnover is next.':'Track permits, the utility application, and activation on the Net Metering board.'}</p>}
        {requested && openNetMetering && <button type="button" className="text-link" onClick={openNetMetering}>Open Net Metering card <ArrowUpRight size={15} aria-hidden="true"/></button>}
        {canEdit && current==='Quotation and Follow-up' && openQuotation && <button type="button" className="text-link" onClick={openQuotation}>Open quotations <ArrowUpRight size={15} aria-hidden="true"/></button>}
        {action ? <RecordForm key={action} label={action==='choice'?'Save choice':action==='close_lost'?'Confirm closed lost':action==='back'?'Move project back':advanceLabel || 'Save'} submit={async values=>{
          const client_id=client.id;
          const note=String(values.get('note') ?? '');
          const update:ProjectWorkflowAction=action==='choice'
            ? {op:action,client_id,requested:values.get('requested')==='yes'}
            : action==='back'
              ? {op:action,client_id,expected_stage:client.stage,target_stage:values.get('target_stage') as Client['stage'],note}
              : {op:action,client_id,expected_stage:client.stage,note};
          await api('project-workflow',update);
          setAction(undefined);
          await onSave();
        }}>
          {action==='choice' ? <Field title="Does the client want net metering?" wide><select name="requested" required defaultValue={requested==null?'':requested?'yes':'no'}>
            <option value="">Select an answer</option><option value="yes">Yes</option><option value="no">No</option>
          </select></Field> : <>
            {action==='back' && <Field title="Earlier stage" wide><select name="target_stage" required>
              {previous.map(({label})=><option key={label} value={label==='Quotation and Follow-up'?'Proposal':label}>{label}</option>)}
            </select></Field>}
            {action==='advance' && application && (outstanding>0 || noReminder) && <p className="notice wide">
              {outstanding>0 && `${outstanding} outstanding ${outstanding===1?'requirement will':'requirements will'} carry over. `}
              {noReminder && 'This phase has no assigned reminder.'}
            </p>}
            <Field title="Milestone note (optional)" wide><textarea name="note" maxLength={500} rows={2}/></Field>
          </>}
          <button className="text-link wide" type="button" onClick={()=>setAction(undefined)}>Cancel</button>
        </RecordForm> : <div className="actions project-workflow-controls">
          {canEdit && signing && mayChangeChoice && <button type="button" className={requested==null?'primary':''} onClick={()=>setAction('choice')}>
            {requested==null?'Record net metering choice':'Change net metering choice'}</button>}
          {mayAdvance && advanceLabel && (!signing || requested!=null) && <button type="button" className="primary" onClick={()=>setAction('advance')}>{advanceLabel}</button>}
          {(mayGoBack || mayClose) && <details className="project-more-actions" onBlur={event=>{
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open=false;
          }} onKeyDown={event=>{
            if (event.key!=='Escape' || !event.currentTarget.open) return;
            event.currentTarget.open=false;
            event.currentTarget.querySelector('summary')?.focus();
          }}>
            <summary><Ellipsis size={17} aria-hidden/>More actions</summary>
            <div className="project-more-actions-list">
              {mayGoBack && <button type="button" onClick={()=>setAction('back')}>Go back to an earlier stage</button>}
              {mayClose && <button type="button" onClick={()=>setAction('close_lost')}>Close as lost</button>}
            </div>
          </details>}
        </div>}
      </div>}
      <ol className="progress-steps" aria-label="Project stages">{steps.map(({label,state,milestone})=>
        <li key={label} className={'progress-step '+state} aria-current={state==='current'?'step':undefined}>
          <span className="progress-dot" aria-hidden>{state==='complete'?<Check size={13}/>:state==='current' && <span/>}</span>
          <div className="progress-step-body"><div className="progress-step-heading"><strong>{label}</strong>
            {state==='upcoming'?<span className="sr-only">Upcoming</span>:<small className="progress-step-status">
              {state==='complete'?'Completed':state==='current'?(milestone?.source==='teamup'?'From Teamup':label==='Closed Lost' || label==='Project Complete'?'Outcome':'Current stage'):'Not reached'}
            </small>}
          </div>
            {milestone && <p className="record-meta">{milestone.source==='teamup'?'Follow-up call · ':'Entered '}<time dateTime={milestone.date}>{showDate(milestone.date)}</time>{milestone.employee?' · '+milestone.employee:''}{milestone.note?' · '+milestone.note:''}</p>}
          </div>
        </li>)}</ol>
    </Section>
    <div className="progress-side">
      <Section title="Upcoming visits"><DirectoryVisits visits={upcoming}/></Section>
      <Section title="Recorded milestones">
        {error && <p className="error" role="alert">{error}</p>}
        {timeline.length?<ul className="record-list">{timeline.map((entry,index)=>{
            const assessmentComplete=entry.label==='Assessment completed';
            const complete=assessmentComplete || entry.stage==='Project Complete';
            const Icon=complete?CircleCheck:Clock3;
            return <li className={'record progress-moment'+(complete?' complete':'')} key={index}>
              <Icon size={16} aria-hidden/><div><strong className={assessmentComplete?'assessment-complete-badge':undefined}>{entry.label}</strong>
                <p className="record-meta"><time dateTime={entry.date}>{showDate(entry.date)}</time> · {entry.employee ?? (entry.visit_start || entry.source==='teamup' || entry.note==='Teamup · IS-FOLLOW UP CALL'?'Teamup sync':'Employee unavailable')}</p>
                {entry.note && <p>{entry.note}</p>}{entry.visit_start && <p>New time · {showDate(entry.visit_start)}</p>}
              </div>
            </li>;
          })}</ul>:milestones?<Empty>No milestones recorded.</Empty>:!error && <p className="muted" role="status">Loading milestones…</p>}
      </Section>
    </div>
  </div>;
}
