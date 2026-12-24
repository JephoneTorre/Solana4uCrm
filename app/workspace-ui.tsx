'use client';
import {useEffect,useRef,type ReactNode} from 'react';
import {ArrowDownToLine,ArrowRight,CalendarDays,Camera,Check,ChevronLeft,ChevronRight,ExternalLink,FileText,MapPin,Plus,X} from 'lucide-react';
import Image from 'next/image';
import {manilaDay,projectStage,projectStages,type Activity,type Client,type ClientFile,type Employee,type ProjectStage,type Task,type Visit} from '../lib/model';
import solanaLogo from './brand/solana4u-logo.webp';
import solanaWordmark from './brand/solana4u-wordmark.webp';

export const dayOf = (value:string) => manilaDay(new Date(value));
export const dateLabel = (value:string) => new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',month:'short',day:'numeric',year:'numeric'}).format(new Date(value));
export const timeLabel = (value:string) => new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit'}).format(new Date(value));
export const cityOf = (address:string) => address.split(',').map(part=>part.trim()).filter(part=>part && !/^Philippines$/i.test(part)).slice(-2).join(', ') || 'Location pending';
export const dueOf = (task:Task) => task.next_check ?? task.due_date;

export function Brand({compact=false}:{compact?:boolean}) {
  return <span className="brand"><Image src={compact?solanaWordmark:solanaLogo}
    alt={compact?'Solana4U':'Solana4U. Your solar energy solutions provider'} unoptimized/></span>;
}
export function Empty({children}:{children:ReactNode}) {return <p className="empty">{children}</p>;}
export function Section({title,action,children,id,className,icon}:{title:string;action?:ReactNode;children:ReactNode;id?:string;className?:string;icon?:ReactNode}) {
  return <section className={className?'panel '+className:'panel'} id={id}>
    <header className="panel-head"><h2>{icon}{title}</h2>{action}</header>{children}
  </section>;
}
export function Stage({stage}:{stage:Client['stage']|ProjectStage}) {
  const label=stage==='Quotation and Follow-up'?stage:projectStage(stage);
  return <span className={'stage s'+projectStages.indexOf(label)}><i aria-hidden/>{label}</span>;
}
export function Dialog({title,children,close,kind='editor',className}:{title:string;children:ReactNode;close:()=>void;kind?:'editor'|'intake'|'navigation'|'event-popup';className?:string}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const element=ref.current;
    if (element && !element.open) element.showModal();
    return ()=>{if(element?.open) element.close();};
  },[]);
  return <dialog ref={ref} className={['workspace-dialog',kind,className].filter(Boolean).join(' ')} aria-label={title} onCancel={event=>{event.preventDefault();close();}}
    onClick={event=>{if(event.target===event.currentTarget) close();}}>
    <div className="dialog-inner">
      <header className="dialog-title"><h2>{title}</h2><button className="icon-button" type="button" aria-label="Close dialog" onClick={close}><X size={20}/></button></header>
      {children}
    </div>
  </dialog>;
}
export function TaskRows({tasks,client,person,edit,complete,open,showClient=true,busy}:{
  tasks:Task[];client:(id:string)=>Client|undefined;person:(id:string|null)=>string;
  edit:(task:Task)=>void;complete:(task:Task)=>void;open:(id:string)=>void;showClient?:boolean;busy?:string;
}) {
  return tasks.length?<ul className="record-list">{tasks.map(task=><li className="record" key={task.id}>
    <span className="record-marker task-marker"><Check size={17}/></span><div className="grow">
      <button className="record-title" onClick={()=>edit(task)}>{task.title}</button>
      <p className="record-meta">{showClient && <><button className="text-link" onClick={()=>open(task.client_id)}>{client(task.client_id)?.name ?? 'Client'}</button><span aria-hidden> · </span></>}
        {person(task.assignee)}{dueOf(task) && ' · '+(task.next_check?'Follow up ':'Due ')+dateLabel(dueOf(task)!)}</p>
      {task.pending_reason && <p className="record-meta">{task.pending_reason}</p>}
    </div><div className="record-actions"><span className={'badge '+(task.status==='Done'?'positive':task.status==='Pending'?'warning':'neutral')}>{task.status}</span>
    {task.status!=='Done' && <button className="compact" disabled={busy===task.id} onClick={()=>complete(task)}><Check size={15}/>Mark done</button>}</div>
  </li>)}</ul>:<Empty>No tasks in this group.</Empty>;
}
export function VisitRows({visits,client,person,open,upload,reschedule,cancel,reconcile,retry,teamupUrl,teamupCalendar,isEngineer,canManage,busy,detail=false,demo=false}:{
  visits:Visit[];client:(id:string)=>Client|undefined;person:(id:string|null)=>string;open:(id:string)=>void;upload:(card:Client)=>void;
  reschedule:(card:Client,visit:Visit)=>void;cancel:(card:Client,visit:Visit)=>void;reconcile:(id:string)=>void;retry:(id:string)=>void;
  teamupUrl:string|null;teamupCalendar:string|null;isEngineer:boolean;canManage:boolean;busy?:string;detail?:boolean;demo?:boolean;
}) {
  return visits.length?<ul className="record-list">{visits.map(visit=>{
    const card=client(visit.client_id);
    const status=visit.sync_status==='Error'?'Failed':visit.sync_status==='Queued'?'Pending':
      visit.status==='Tentative'?'Tentative':visit.teamup_id?(demo?'Simulated sync':'Synced'):'CRM only';
    const editable=visit.status!=='Cancelled' && ['Not scheduled','Synced'].includes(visit.sync_status);
    const conflict=visit.sync_error?.startsWith('Conflict:');
    const endDate=dayOf(visit.starts_at)===dayOf(visit.ends_at)?'':dateLabel(visit.ends_at)+' ';
    return <li className="record visit-record" key={visit.id}>
      <span className="record-marker visit-marker"><CalendarDays size={17}/></span><div className="grow">
        {!detail && card && <button className="record-title" onClick={()=>open(card.id)}>{card.name}</button>}
        <div><strong>{card?.isb} · {visit.kind}</strong>{visit.status==='Cancelled' && <span className="record-meta"> · Cancelled</span>}</div>
        <p className="record-meta">{dateLabel(visit.starts_at)} · {timeLabel(visit.starts_at)}–{endDate}{timeLabel(visit.ends_at)} Manila · {person(visit.engineer)}</p>
        <p className="visit-address"><MapPin size={14}/>{visit.address}</p>
        {visit.notes && detail && <p className="record-meta">{visit.notes}</p>}
        {detail && visit.remote_title && visit.remote_title!==card?.isb+' | '+visit.kind && <p className="record-meta">Teamup title · {visit.remote_title}</p>}
        {visit.remote_engineer && visit.remote_engineer!==person(visit.engineer) && <p className="record-meta">Teamup engineer {visit.remote_engineer}</p>}
        {visit.sync_error && <p className="error">{visit.sync_error}</p>}
        <div className="actions visit-links">
          {visit.address && <a className="text-link" target="_blank" rel="noreferrer" href={'https://www.google.com/maps/dir/?api=1&destination='+encodeURIComponent(visit.address)}>Get directions <ExternalLink size={13}/></a>}
          {teamupUrl && teamupCalendar && visit.teamup_calendar_id===teamupCalendar && visit.teamup_id && visit.status==='Scheduled' &&
            <a className="text-link" target="_blank" rel="noreferrer" href={teamupUrl+'?date='+dayOf(visit.starts_at)+'&view=d'}>Open in Teamup <ExternalLink size={13}/></a>}
          {isEngineer && card && <button className="text-link" onClick={()=>upload(card)}><Camera size={15}/>Upload photos</button>}
        </div>
      </div><div className="record-actions"><span className={'badge '+(visit.sync_status==='Error'?'negative':visit.sync_status==='Queued'?'warning':visit.status!=='Scheduled'?'neutral':'positive')}>{status}</span>
        {canManage && card && editable && <>
          {visit.calendar_ids.length>0 && <button className="compact" onClick={()=>reschedule(card,visit)}>Edit visit</button>}
          <button className="text-link" onClick={()=>cancel(card,visit)}>Cancel visit</button>
        </>}
        {canManage && visit.sync_status==='Error' && (conflict ?
          <button className="compact" disabled={busy===visit.id} onClick={()=>reconcile(visit.id)}>Load from Teamup</button> :
          <button className="compact" disabled={busy===visit.id} onClick={()=>retry(visit.id)}>Retry</button>)}
      </div>
    </li>;
  })}</ul>:<Empty>No visits here.</Empty>;
}
export function FileRows({files,person}:{files:ClientFile[];person:(id:string|null)=>string}) {
  return files.length?<ul className="record-list">{files.map(file=><li className="record" key={file.id}>
    <span className="record-marker file-marker"><FileText size={17}/></span><div className="grow"><strong className="break-words">{file.name}</strong>
      <p className="record-meta">{person(file.uploader)} · {dateLabel(file.created_at)}</p>
      <div className="actions file-status"><span className={'badge '+(file.available?'positive':'neutral')}>{file.available?'Available in CRM':'Upload incomplete'}</span>
      <span className={'badge '+(file.archive_status==='Error'?'negative':'neutral')}>
        {file.archive_status==='Saved locally'?'Saved to local Sync folder':file.archive_status==='Error'?'Sync archive error':file.client_id?'Sync archive pending':'Archive after client is linked'}
      </span></div>
      {file.archived_path && <p className="record-meta break-words">{file.archived_path} · Cloud sync unverified</p>}
    </div>{file.available && <a className="button-link compact" aria-label={'Download '+file.name} href={'/api/files/'+file.id}><ArrowDownToLine size={15}/>Download</a>}
  </li>)}</ul>:<Empty>No files uploaded.</Empty>;
}

const activityLabels:Record<string,string>={clients:'Client',inquiries:'Inquiry',tasks:'Task',visits:'Visit',calendar_events:'Calendar event',files:'File',proposals:'Proposal',employees:'Employee'};
export function ActivityRows({items,client,employees,open}:{items:Activity[];client:(id:string)=>Client|undefined;employees:Employee[];open?:(id:string)=>void}) {
  return items.length?<ol className="record-list">{items.map(item=>{
    const card=item.client_id?client(item.client_id):undefined;
    const fields=Object.keys(item.changes).filter(key=>!['id','client_id','created_at','object_key'].includes(key));
    const action=item.action==='insert'?'added':item.action==='update'?'updated':item.action;
    return <li className="record" key={item.id}><span className="timeline-dot" aria-hidden/><div className="grow">
      <strong>{activityLabels[item.entity] ?? item.entity} {action}</strong>
      <p className="record-meta">{employees.find(person=>person.id===item.actor)?.name ?? 'System'} · {dateLabel(item.created_at)} · {timeLabel(item.created_at)}</p>
      {!!fields.length && item.action!=='insert' && <p className="record-meta">{fields.map(field=>field.replaceAll('_',' ')).join(', ')}</p>}
    </div>{card && open && <button className="text-link" onClick={()=>open(card.id)}>{card.name}<ChevronRight size={15}/></button>}</li>;
  })}</ol>:<Empty>No recent activity.</Empty>;
}
export function ClientList({clients,person,open}:{clients:Client[];person:(id:string|null)=>string;open:(id:string)=>void}) {
  if(!clients.length) return <Empty>No clients match these filters.</Empty>;
  return <div className="table-scroll"><table className="client-table"><thead><tr><th scope="col">Client</th><th scope="col">Municipality / location</th>
    <th scope="col">Stage</th><th scope="col">Assigned to</th><th scope="col">Next action</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
    <tbody>{clients.map(card=><tr key={card.id}><td data-label="Client"><button className="record-title" onClick={()=>open(card.id)}>{card.name}</button><small className="isb">{card.isb}</small></td>
      <td data-label="Location">{cityOf(card.address)}</td><td data-label="Stage"><Stage stage={card.stage}/></td><td data-label="Assigned to">{person(card.owner)}</td>
      <td data-label="Next action">{card.next_action || '—'}</td><td className="table-arrow"><button className="icon-button" aria-label={'Open '+card.name} onClick={()=>open(card.id)}><ArrowRight size={17}/></button></td>
    </tr>)}</tbody></table></div>;
}

const weekdays = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'] as const;
export function MonthCalendar({month,selectedDay,today,visits,client,onMonth,onSelect,onSchedule}:{
  month:string;selectedDay:string;today:string;visits:Visit[];client:(id:string)=>Client|undefined;
  onMonth:(next:string)=>void;onSelect:(day:string)=>void;onSchedule?:(day:string)=>void;
}) {
  const [year,mon] = month.split('-').map(Number);
  const first = new Date(Date.UTC(year,mon-1,1));
  const startOffset = first.getUTCDay();
  const daysInMonth = new Date(Date.UTC(year,mon,0)).getUTCDate();
  const cellCount = Math.ceil((startOffset+daysInMonth)/7)*7;
  const title = new Intl.DateTimeFormat('en-PH',{timeZone:'UTC',month:'long',year:'numeric'}).format(first);
  const stepMonth = (delta:number) => new Date(Date.UTC(year,mon-1+delta,1)).toISOString().slice(0,7);
  const byDay = new Map<string,Visit[]>();
  for (const visit of [...visits].sort((a,b)=>a.starts_at.localeCompare(b.starts_at))) {
    const key = dayOf(visit.starts_at);
    const list = byDay.get(key) ?? [];
    list.push(visit);
    byDay.set(key,list);
  }
  const cells = Array.from({length:cellCount},(_,index)=>{
    const date = new Date(Date.UTC(year,mon-1,1-startOffset+index));
    const iso = date.toISOString().slice(0,10);
    return {iso,dayNumber:date.getUTCDate(),inMonth:date.getUTCFullYear()===year && date.getUTCMonth()===mon-1};
  });
  return <section className="panel calendar-panel" aria-label={title+' visit calendar'}>
    <header className="panel-head calendar-head">
      <h2>{title}</h2>
      <div className="actions">
        <button type="button" className="icon-button compact" aria-label="Previous month" onClick={()=>onMonth(stepMonth(-1))}><ChevronLeft size={16}/></button>
        <button type="button" className="compact" onClick={()=>{onMonth(today.slice(0,7));onSelect(today);}}>Today</button>
        <button type="button" className="icon-button compact" aria-label="Next month" onClick={()=>onMonth(stepMonth(1))}><ChevronRight size={16}/></button>
      </div>
    </header>
    <div className="calendar-weekdays" aria-hidden>{weekdays.map(name=><div key={name}>{name}</div>)}</div>
    <div className="calendar-grid">
      {cells.map(({iso,dayNumber,inMonth})=>{
        const items = byDay.get(iso) ?? [];
        const activeCount = items.filter(visit=>visit.status==='Scheduled').length;
        const date = dateLabel(iso+'T12:00:00+08:00');
        const label = date+(items.length?', '+items.length+(items.length===1?' visit':' visits'):'');
        return <div className="calendar-day-cell" key={iso}>
          <button type="button" aria-label={label} aria-pressed={iso===selectedDay}
            className={'calendar-day'+(inMonth?'':' is-outside')+(iso===today?' is-today':'')+(iso===selectedDay?' is-selected':'')}
            onClick={()=>{if(!inMonth) onMonth(iso.slice(0,7));onSelect(iso);}}>
            <span className="calendar-day-top">
              <span className="calendar-day-num">{dayNumber}</span>
              {!!items.length && <span className={'calendar-count'+(activeCount?'':' is-cancelled')}>{items.length}</span>}
            </span>
            {!!items.length && <span className="calendar-events">
              {items.slice(0,3).map(visit=>{
                const tone = visit.status==='Cancelled'?'is-cancelled':visit.sync_status==='Error'?'is-error':visit.sync_status==='Queued'?'is-pending':'';
                return <span className={'calendar-event '+tone} key={visit.id}>
                  <span>{timeLabel(visit.starts_at)}</span> {client(visit.client_id)?.name ?? visit.kind}
                </span>;
              })}
              {items.length>3 && <span className="calendar-more">+{items.length-3} more</span>}
            </span>}
          </button>
          {onSchedule && <button type="button" className="calendar-day-add" aria-label={'Schedule visit on '+date}
            title={'Schedule visit on '+date} onClick={()=>onSchedule(iso)}>
            <Plus size={16} aria-hidden="true"/>
          </button>}
        </div>;
      })}
    </div>
  </section>;
}
