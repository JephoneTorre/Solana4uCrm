'use client';

import {useEffect,useId,useState} from 'react';
import {ArrowUpRight,CalendarDays,Check,ChevronDown,ChevronUp,Clock3,MapPin,UserRound} from 'lucide-react';
import type {CalendarPopup} from '../lib/calendar-model';
import {appointmentTime,isUpcoming,nextVisit,progressSteps,type DirectoryCard,type DirectoryVisit,type Milestone} from '../lib/client-directory';
import {projectStage,type Client,type ProjectStage} from '../lib/model';
import type {NetMeteringApplication} from '../lib/net-metering';
import type {ProjectWorkflowAction} from '../lib/validation';
import {CalendarEventAttachments,CalendarEventInformation,CalendarEventSummary} from './calendar-event-dialog';
import {api,Field,RecordForm} from './forms';
import {cityOf,dateLabel,Empty,Section,Stage,timeLabel} from './workspace-ui';

const momentDate=new Intl.DateTimeFormat('en-PH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Manila'});
const showDate=(value:string)=>value.length===10?dateLabel(value):momentDate.format(new Date(value));
const appointmentLabel=(visit:DirectoryVisit)=>visit.all_day?dateLabel(visit.start)+' · All day':showDate(visit.start);
const cardName=(card:DirectoryCard)=>card.name || 'Client name pending';
export const nextAction=(card:DirectoryCard)=>card.next_action || (card.id?'No next action set':'Review client details');

export function DirectoryCards({cards,person,open,filtered}:{cards:DirectoryCard[];person:(id:string|null)=>string;open:(card:DirectoryCard)=>void;filtered:boolean}) {
  if (!cards.length) return <div className="panel directory-empty"><Empty>
    {filtered?'No clients match these filters.':'No ISB clients are available in your CRM records or imported calendars.'}
  </Empty></div>;
  return <ul className="directory-grid" aria-label="Client records">{cards.map(card=>{
    const upcoming=nextVisit(card.visits);
    return <li key={card.isb.toLowerCase()} className="directory-card">
      <div className="directory-card-top"><span className="isb id-chip">{card.isb}</span>{card.stage && <Stage stage={card.stage}/>}</div>
      <h2><button className="record-title directory-open" onClick={()=>open(card)}>{cardName(card)}<ArrowUpRight size={17} aria-hidden/></button></h2>
      <div className="directory-meta"><span><MapPin size={15} aria-hidden/>{cityOf(card.address)}</span><span><UserRound size={15} aria-hidden/>{person(card.owner)}</span></div>
      {card.id && <div className="directory-action"><small>Next action</small><strong>{nextAction(card)}</strong></div>}
      {(upcoming || card.id) && <div className="directory-visit"><CalendarDays size={16} aria-hidden/><span>{upcoming?<><small>Next confirmed visit</small><strong>{appointmentLabel(upcoming)}</strong></>:'No visit scheduled'}</span></div>}
    </li>;
  })}</ul>;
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

export function ClientTeamupDetails({visits,open}:{visits:DirectoryVisit[];open:(id:string)=>void}) {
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
        <div className="event-overview"><CalendarEventSummary popup={active.popup}/></div>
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

export function ClientProgress({isb,stage,visits,client,canEdit,onSave,openNetMetering,openQuotation}:{
  isb:string;stage:DirectoryCard['stage'];visits:DirectoryVisit[];client?:Client;canEdit:boolean;onSave:()=>Promise<void>;
  openNetMetering?:()=>void;openQuotation?:()=>void;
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
  const upcoming=visits.filter(visit=>isUpcoming(visit));
  const current=stage===null?null:projectStage(stage);
  const signing=current==='Contract Signing';
  const mayAdvance=canEdit || current==='Installation' || current==='System Turnover';
  const advanceLabel=current && projectActions[current];
  const mayClose=canEdit && requested==null && current!==null &&
    ['Inquiry','Site Assessment','Quotation and Follow-up','Contract Signing'].includes(current);
  const outstanding=application?.requirements.filter(item=>item.phase<=application.phase && item.status!=='Received').length ?? 0;
  const noReminder=application && !application.reminders.some(item=>item.phase===application.phase);
  const mayChangeChoice=requested!==true || (application?.phase===1 && application.status==='To prepare' &&
    !application.requirements.length && !application.reminders.length);
  return <div className="progress-layout">
    <Section title="Project progress">
      {client && <div className="project-actions">
        {signing || requested!=null ? <p><strong>Net metering</strong> · {requested==null?'Decision needed':requested?'Requested':'Standard project'}</p> : null}
        {current==='Net Metering' && application && <p>{application.utility_activated_at?'Utility activation confirmed. Final Net Metering Turnover is next.':'Track permits, the utility application, and activation on the Net Metering board.'}</p>}
        {requested && openNetMetering && <button type="button" className="text-link" onClick={openNetMetering}>Open Net Metering card <ArrowUpRight size={15} aria-hidden="true"/></button>}
        {canEdit && current==='Quotation and Follow-up' && openQuotation && <button type="button" className="text-link" onClick={openQuotation}>Open quotations <ArrowUpRight size={15} aria-hidden="true"/></button>}
        {action ? <RecordForm key={action} label={action==='choice'?'Save choice':action==='close_lost'?'Confirm closed lost':advanceLabel || 'Save'} submit={async values=>{
          const client_id=client.id;
          const update:ProjectWorkflowAction=action==='choice'
            ? {op:action,client_id,requested:values.get('requested')==='yes'}
            : {op:action,client_id,expected_stage:client.stage,note:String(values.get('note') ?? '')};
          await api('project-workflow',update);
          setAction(undefined);
          await onSave();
        }}>
          {action==='choice' ? <Field title="Does the client want net metering?" wide><select name="requested" required defaultValue={requested==null?'':requested?'yes':'no'}>
            <option value="">Select an answer</option><option value="yes">Yes</option><option value="no">No</option>
          </select></Field> : <>
            {action==='advance' && application && (outstanding>0 || noReminder) && <p className="notice wide">
              {outstanding>0 && `${outstanding} outstanding ${outstanding===1?'requirement will':'requirements will'} carry over. `}
              {noReminder && 'This phase has no assigned reminder.'}
            </p>}
            <Field title="Milestone note (optional)" wide><textarea name="note" maxLength={500} rows={2}/></Field>
          </>}
          <button className="text-link wide" type="button" onClick={()=>setAction(undefined)}>Cancel</button>
        </RecordForm> : <div className="actions">
          {canEdit && signing && mayChangeChoice && <button type="button" className={requested==null?'primary':''} onClick={()=>setAction('choice')}>
            {requested==null?'Record net metering choice':'Change net metering choice'}</button>}
          {mayAdvance && advanceLabel && (!signing || requested!=null) && <button type="button" className="primary" onClick={()=>setAction('advance')}>{advanceLabel}</button>}
          {mayClose && <button type="button" className="text-link" onClick={()=>setAction('close_lost')}>Close as lost</button>}
        </div>}
      </div>}
      <ol className="progress-steps">{progressSteps(stage,milestones ?? [],requested).map(({label,state,milestone})=>
        <li key={label} className={'progress-step '+state} aria-current={state==='current'?'step':undefined}>
          <span className="progress-dot" aria-hidden>{state==='complete'?<Check size={15}/>:state==='current' && <span/>}</span>
          <div><strong>{label}</strong><small>{state==='complete'?'Completed':state==='current'?(label==='Closed Lost' || label==='Project Complete'?'Outcome':'Current stage'):state==='skipped'?'Not reached':'Upcoming'}</small>
            {milestone && <p className="record-meta">Entered <time dateTime={milestone.date}>{showDate(milestone.date)}</time>{milestone.employee?' · '+milestone.employee:''}{milestone.note?' · '+milestone.note:''}</p>}
          </div>
        </li>)}</ol>
    </Section>
    <div className="progress-side">
      <Section title="Upcoming visits"><DirectoryVisits visits={upcoming}/></Section>
      <Section title="Recorded milestones">
        {error?<p className="error" role="alert">{error}</p>:!milestones?<p className="muted" role="status">Loading milestones…</p>:
          !milestones.length?<Empty>No milestones recorded.</Empty>:<ul className="record-list">{milestones.map((entry,index)=><li className="record progress-moment" key={index}>
            <Clock3 size={16} aria-hidden/><div><strong>{entry.label}</strong>
              <p className="record-meta"><time dateTime={entry.date}>{showDate(entry.date)}</time> · {entry.employee ?? (entry.visit_start?'Teamup sync':'Employee unavailable')}</p>
              {entry.note && <p>{entry.note}</p>}{entry.visit_start && <p>New time · {showDate(entry.visit_start)}</p>}
            </div>
          </li>)}</ul>}
      </Section>
    </div>
  </div>;
}
