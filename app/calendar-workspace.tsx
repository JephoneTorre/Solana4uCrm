'use client';

import {useEffect,useRef,useState,type CSSProperties,type MouseEventHandler,type ReactNode} from 'react';
import {CalendarDays,Check,ChevronDown,ChevronLeft,ChevronRight,MapPin,Plus,Search} from 'lucide-react';
import type {CalendarConnection,CalendarEvent,CalendarPopup,CalendarSaveResult,CalendarSearchResult,CalendarSnapshot} from '../lib/calendar-model';
import {calendarColorText} from '../lib/calendar-model';
import {manilaDay,roles,type Client} from '../lib/model';
import {api,ApiError,Field,RecordForm} from './forms';
import {dateLabel,Dialog,Empty,Section,timeLabel} from './workspace-ui';
import {CalendarEventDetails,CalendarEventForm,eventDay,eventSpan,staffStyle,useCalendarSubcalendars} from './calendar-event-dialog';
import {CalendarEventPreview,useCalendarEventPreview} from './calendar-event-preview';
import {useWorkspacePreference} from './workspace-preferences';

const date=(value:string)=>new Date(value+'T12:00:00+08:00');
function shift(value:string,days:number) {
  const next=date(value);
  next.setUTCDate(next.getUTCDate()+days);
  return manilaDay(next);
}
const dateTime=(value:string)=>dateLabel(value)+' '+timeLabel(value);
type View='Month'|'Week'|'Agenda';
type CalendarFilters={selected?:string[];combine:boolean;subcalendarOwner?:string;hiddenSubcalendars:number[]};
const defaultFilters:CalendarFilters={combine:false,hiddenSubcalendars:[]};
function isCalendarFilters(value:unknown):value is CalendarFilters {
  if (!value || typeof value!=='object') return false;
  const {selected,combine,subcalendarOwner,hiddenSubcalendars}=value as Partial<CalendarFilters>;
  return (selected===undefined || (Array.isArray(selected) && selected.every(id=>typeof id==='string'))) &&
    (subcalendarOwner===undefined || typeof subcalendarOwner==='string') && typeof combine==='boolean' &&
    Array.isArray(hiddenSubcalendars) && hiddenSubcalendars.every(Number.isSafeInteger);
}
function daysFor(view:View,anchor:string) {
  if (view==='Agenda') return Array.from({length:28},(_,index)=>shift(anchor,index));
  const start=view==='Month'?anchor.slice(0,7)+'-01':anchor;
  const weekday=date(start).getUTCDay();
  const first=shift(start,-(view==='Week'?weekday:(weekday+6)%7));
  return Array.from({length:view==='Month'?42:7},(_,index)=>shift(first,index));
}
function RoleGroup({name,selected}:{name:string;selected?:string[]}) {
  return <fieldset className="wide"><legend>{name==='view_roles'?'Can view':'Can edit'}</legend>
    <div className="actions">{roles.filter(role=>role!=='Admin').map(role=><label key={role} className="checkbox">
      <input type="checkbox" name={name} value={role} defaultChecked={selected?.includes(role)}/>{role}</label>)}</div>
  </fieldset>;
}

export function CalendarSetup() {
  const path='calendars/sync';
  const [snapshot,setSnapshot]=useState<CalendarSnapshot>();
  const [selected,setSelected]=useState<CalendarConnection>();
  const [notice,setNotice]=useState('');
  async function refresh() {setSnapshot(await api<CalendarSnapshot>(path));}
  useEffect(()=>{
    let active=true;
    const load=async()=>{
      try {const value=await api<CalendarSnapshot>(path);if (active) setSnapshot(value);}
      catch (error) {if (active) setNotice((error as Error).message);}
    };
    void load();
    const timer=setInterval(load,15000);
    return ()=>{active=false;clearInterval(timer);};
  },[]);
  async function sync(id:string) {
    try {
      const result=await api<{queued:number}>('calendars/sync',{id});
      const latest=await api<CalendarSnapshot>(path);
      setSnapshot(latest);
      const connection=latest.connections.find(item=>item.id===id);
      setNotice(result.queued?'Teamup sync requested.':connection?.enabled?'A Teamup sync was already requested.':'This connection is disabled.');
    } catch(error) {setNotice((error as Error).message);}
  }
  return <Section title="Teamup connections">
    {notice && <p className="notice" role="status">{notice}</p>}
    {snapshot?.worker_configuration_error && <p className="error">{snapshot.worker_configuration_error}</p>}
    <ul className="record-list">{snapshot?.connections.map(connection=>{
      const activity=snapshot.sync_activity?.[connection.id];
      const status=!connection.enabled?'Disabled':connection.sync_error?'Sync failed':activity?.running?'Syncing':
        activity?.retry_error?'Waiting to retry':activity?'Sync queued':connection.last_sync_at?'Connected':'Awaiting first sync';
      return <li className="record" key={connection.id}>
      <div className="grow"><strong>{connection.name}</strong><p className="record-meta">
        {status}
        {connection.last_sync_at && ' · Last successful sync '+dateTime(connection.last_sync_at)}</p>
        {activity && <p className="record-meta">{activity.pending} pending · Oldest queued {dateTime(activity.oldest)}</p>}
        {(connection.sync_error || activity?.retry_error) && <p className="error">{connection.sync_error || activity?.retry_error}</p>}</div>
      <div className="actions"><button onClick={()=>setSelected(connection)}>Configure</button>
        {connection.enabled && <button disabled={!!snapshot.worker_configuration_error} onClick={()=>void sync(connection.id)}>Sync now</button>}</div>
    </li>;})}</ul>
    {selected && <Dialog title={selected.name} close={()=>setSelected(undefined)}>
      <RecordForm label="Save connection" submit={async form=>{
        const numbers=String(form.get('subcalendars')).trim().split(/[\s,]+/).filter(Boolean).map(Number);
        await api('calendars/setup',{id:selected.id,provider_id:String(form.get('provider_id')).trim()||null,
          staff_url:String(form.get('staff_url')).trim()||null,subcalendars:numbers,
          enabled:form.has('enabled'),writes_enabled:form.has('writes_enabled'),
          past_days:Number(form.get('past_days')),future_days:Number(form.get('future_days')),
          view_roles:form.getAll('view_roles'),edit_roles:form.getAll('edit_roles')});
        setSelected(undefined);await refresh();setNotice('Calendar settings saved.');
      }}>
        <Field title="Teamup calendar ID"><input name="provider_id" defaultValue={selected.provider_id ?? ''}/></Field>
        <Field title="Numeric sub-calendar IDs"><input name="subcalendars" defaultValue={selected.subcalendars.join(', ')}/></Field>
        <Field title="Employee Teamup account URL" wide><input type="url" name="staff_url" defaultValue={selected.staff_url ?? ''}/></Field>
        <Field title="Import days before today"><input type="number" name="past_days" min="0" max="365" required defaultValue={selected.past_days}/></Field>
        <Field title="Import days after today"><input type="number" name="future_days" min="0" max="365" required defaultValue={selected.future_days}/></Field>
        <RoleGroup name="view_roles" selected={selected.view_roles}/><RoleGroup name="edit_roles" selected={selected.edit_roles}/>
        <label className="checkbox"><input type="checkbox" name="enabled" defaultChecked={selected.enabled}/>Enable mirroring</label>
        <label className="checkbox"><input type="checkbox" name="writes_enabled" defaultChecked={selected.writes_enabled}/>Enable event writes</label>
      </RecordForm>
    </Dialog>}
  </Section>;
}

const hours=Array.from({length:24},(_,hour)=>hour);
type CreateEvent = (day:string,time?:string)=>void;
function createInCell(day:string,create?:CreateEvent):MouseEventHandler<HTMLDivElement> | undefined {
  if (create) return event=>{
    if (event.target instanceof Element && !event.target.closest('button')) create(day);
  };
}

function eventColorStyle(colors:string[]):CSSProperties {
  const [first]=colors;
  if (!first) return {};
  if (colors.length>1) {
    const stops=colors.map((color,index)=>`${color} ${100*index/colors.length}% ${100*(index+1)/colors.length}%`);
    return {'--event-stripe':`linear-gradient(${stops.join(', ')})`} as CSSProperties;
  }
  return {'--event-background':first,'--event-stripe':first,'--event-text':calendarColorText(first)} as CSSProperties;
}

function timedEvents(day:string,events:CalendarEvent[]) {
  const dayStart=Date.parse(day+'T00:00:00+08:00');
  const minutes=(value:string)=>(Date.parse(value)-dayStart)/60000;
  const slots=events.filter(event=>!event.cancelled && !event.details.all_day)
    .map(event=>({event,start:minutes(event.details.start_dt),end:minutes(event.details.end_dt)}))
    .filter(slot=>slot.start<1440 && slot.end>0)
    .map(slot=>({...slot,start:Math.max(0,slot.start),end:Math.min(1440,Math.max(slot.end,slot.start+24))}))
    .sort((a,b)=>a.start-b.start || b.end-a.end);
  const groups:{end:number;lanes:number[];events:(typeof slots[number]&{lane:number})[]}[]=[];
  for (const slot of slots) {
    let group=groups.at(-1);
    if (!group || group.end<=slot.start) {
      group={end:slot.end,lanes:[],events:[]};
      groups.push(group);
    }
    const free=group.lanes.findIndex(end=>end<=slot.start);
    const lane=free===-1?group.lanes.length:free;
    group.lanes[lane]=slot.end;
    group.end=Math.max(group.end,slot.end);
    group.events.push({...slot,lane});
  }
  return groups.flatMap(group=>group.events.map(slot=>({...slot,lanes:group.lanes.length})));
}

function WeekSchedule({days,events,name,style,open,create,highlight,preview}:{days:string[];events:CalendarEvent[];
  name:(event:CalendarEvent)=>string|undefined;style:(event:CalendarEvent)=>CSSProperties;
  open:(event:CalendarEvent)=>void;create?:CreateEvent;highlight?:string;preview:ReturnType<typeof useCalendarEventPreview>['handlers']}) {
  const scroll=useRef<HTMLDivElement>(null);
  const pendingClick=useRef<ReturnType<typeof setTimeout>>(undefined);
  const [focusedSlot,setFocusedSlot]=useState<string>();
  useEffect(()=>{
    const area=scroll.current;
    const morning=area?.querySelector<HTMLElement>('[data-hour="7"]');
    if (area && morning) area.scrollTop=morning.offsetTop;
    return ()=>clearTimeout(pendingClick.current);
  },[]);
  const allDay=(day:string)=>events.filter(event=>!event.cancelled && event.details.all_day
    && event.details.start_dt<=day && event.details.end_dt>=day);
  const weekday=new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',weekday:'short',day:'numeric',month:'short'});
  const columns=days.map(day=>({day,slots:timedEvents(day,events)}));
  const openHours=columns.flatMap(({day,slots},column)=>hours.filter(hour=>!slots.some(slot=>slot.start<=hour*60 && slot.end>hour*60))
    .map(hour=>({column,hour,key:day+'-'+hour})));
  const defaultSlot=openHours.find(slot=>slot.key===manilaDay()+'-9') ?? openHours.find(slot=>slot.hour===9) ?? openHours[0];
  const tabSlot=openHours.some(slot=>slot.key===focusedSlot)?focusedSlot:defaultSlot?.key;
  return <div ref={scroll} className="calendar-week-scroll" aria-label="Weekly schedule in Philippine time">
    <div className="calendar-week">
      <div className="calendar-week-header">
        <div className="calendar-week-zone">PHT</div>
        {days.map(day=><div key={day} className={day===manilaDay()?'calendar-week-current':''} onDoubleClick={createInCell(day,create)}>
          <strong>{weekday.format(date(day))}</strong>
          {allDay(day).map(event=><button key={event.id} className="calendar-week-event all-day" style={style(event)}
            {...preview(event.id,'week-all-day-'+day+'-'+event.id)}
            data-calendar-highlight={event.id===highlight && day===eventDay(event.details.start_dt)?event.id:undefined}
            onClick={()=>open(event)}>{event.details.title || 'Untitled event'}</button>)}
        </div>)}
      </div>
      <div className="calendar-week-body">
        <div className="calendar-week-hours">{hours.map(hour=><span data-hour={hour} key={hour}>
          {timeLabel(days[0]+'T'+String(hour).padStart(2,'0')+':00:00+08:00')}
        </span>)}</div>
        {columns.map(({day,slots},column)=><div className={'calendar-week-day'+(day===manilaDay()?' calendar-week-current':'')} key={day}
          aria-label={weekday.format(date(day))}>
          {create && openHours.filter(slot=>slot.column===column).map(({hour,key})=>{
            const localTime=String(hour).padStart(2,'0')+':00';
            return <button type="button" key={key} className="calendar-week-slot" data-slot={key}
              style={{top:hour/24*100+'%'}} tabIndex={tabSlot===key?0:-1} onFocus={()=>setFocusedSlot(key)}
              aria-label={'New event '+weekday.format(date(day))+' '+timeLabel(day+'T'+localTime+':00+08:00')}
              onClick={event=>{
                clearTimeout(pendingClick.current);
                const touch=event.nativeEvent instanceof PointerEvent && event.nativeEvent.pointerType==='touch';
                if (event.detail===0 || touch) create(day,localTime);
                else if (event.detail===1) pendingClick.current=setTimeout(()=>create(day,localTime),350);
              }} onDoubleClick={()=>{
                clearTimeout(pendingClick.current);
                create(day,localTime);
              }} onKeyDown={event=>{
                const offsets:Record<string,[number,number]>={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]};
                const offset=offsets[event.key];
                if (!offset) return;
                event.preventDefault();
                const [dx,dy]=offset;
                const next=openHours.filter(slot=>dx?slot.column===column+dx:slot.column===column && (slot.hour-hour)*dy>0)
                  .sort((a,b)=>Math.abs(a.hour-hour)-Math.abs(b.hour-hour))[0];
                if (next) scroll.current?.querySelector<HTMLElement>('[data-slot="'+next.key+'"]')?.focus();
              }}>+</button>;
          })}
          {slots.map(({event,start,end,lane,lanes})=>
            <button key={event.id} className="calendar-week-event timed"
              {...preview(event.id,'week-timed-'+day+'-'+event.id)}
              data-calendar-highlight={event.id===highlight && day===eventDay(event.details.start_dt)?event.id:undefined}
              style={{...style(event),top:start/14.4+'%',height:(end-start)/14.4+'%',left:lane/lanes*100+'%',width:100/lanes+'%'}}
              onClick={()=>open(event)}>
              <strong>{event.details.title || 'Untitled event'}</strong>
              <span>{timeLabel(event.details.start_dt)} · {event.details.who || name(event)}</span>
              {event.sync_status!=='Synced' && <span>{event.sync_status}</span>}
            </button>)}
        </div>)}
      </div>
    </div>
  </div>;
}

export function CalendarWorkspace({clients,client,legacy,sharedEvent,initialVisitDay,onOpenShared,onChange,preferenceKey}:{clients:Client[];client?:Client;legacy?:(mirrored:string[])=>ReactNode;
  sharedEvent?:string;initialVisitDay?:string;onOpenShared?:()=>void;onChange?:()=>void;preferenceKey?:string}) {
  const [view,setView]=useState<View>(()=>typeof window!=='undefined' && window.matchMedia('(max-width: 800px)').matches?'Agenda':'Week');
  const [anchor,setAnchor]=useState(()=>initialVisitDay ?? manilaDay());
  const [filters,setFilters]=useWorkspacePreference(preferenceKey,defaultFilters,isCalendarFilters);
  const calendarPicker=useRef<HTMLDetailsElement>(null);
  const [snapshot,setSnapshot]=useState<CalendarSnapshot>();
  const [editor,setEditor]=useState<{id?:string;event?:CalendarEvent;mode:'save'|'inspect';day?:string;time?:string;calendar?:string;staff?:number;fromVisits?:boolean}|undefined>(
    ()=>initialVisitDay ? {mode:'save',day:initialVisitDay,fromVisits:true} : undefined);
  const [popupResult,setPopupResult]=useState<{id:string;value?:CalendarPopup;error?:string}>();
  const [notice,setNotice]=useState('');
  const [query,setQuery]=useState('');
  const [search,setSearch]=useState<{loading?:boolean;results?:CalendarSearchResult[];more?:boolean;error?:string}>({});
  const [highlight,setHighlight]=useState<CalendarSearchResult>();
  const preview=useCalendarEventPreview();
  const dismissPreview=preview.dismiss;
  const searchRequest=useRef(0);
  const jumped=useRef<CalendarSearchResult>(undefined);
  const calendarContent=useRef<HTMLDivElement>(null);
  const days=daysFor(view,anchor);
  const from=client?shift(manilaDay(),-365):days[0];
  const to=client?shift(manilaDay(),365):days[days.length-1];
  const path='calendars?from='+from+'&to='+to+(client?'&client='+client.id:'');
  useEffect(()=>dismissPreview(),[anchor,view,dismissPreview]);
  useEffect(()=>{
    let active=true;
    const load=async()=>{
      try {const value=await api<CalendarSnapshot>(path);if (active) setSnapshot(value);}
      catch (error) {if (active) setNotice((error as Error).message);}
    };
    void load();
    const timer=setInterval(load,15000);
    return ()=>{active=false;clearInterval(timer);};
  },[path]);
  useEffect(()=>{
    if (sharedEvent) {setEditor({mode:'inspect',id:sharedEvent});onOpenShared?.();}
  },[sharedEvent,onOpenShared]);
  const eventId=editor?.id;
  useEffect(()=>{
    if (!eventId) return;
    let active=true;
    let latestRequest=0;
    const load=async()=>{
      const request=++latestRequest;
      try {
        const value=await api<CalendarPopup>('calendars/event?id='+encodeURIComponent(eventId));
        if(active && request===latestRequest) setPopupResult({id:eventId,value});
      } catch(error) {
        const unavailable=error instanceof ApiError && [401,403,404].includes(error.status);
        if(active && request===latestRequest) setPopupResult(current=>({id:eventId,
          value:!unavailable && current?.id===eventId?current.value:undefined,error:(error as Error).message}));
      }
    };
    void load();
    const timer=setInterval(load,15000);
    window.addEventListener('focus',load);
    return ()=>{active=false;clearInterval(timer);window.removeEventListener('focus',load);};
  },[eventId]);
  const connections=snapshot?.connections ?? [];
  const editable=connections.filter(c=>c.can_edit);
  const installation=editable.find(connection=>connection.id==='technical' && connection.enabled && connection.writes_enabled);
  const {combine}=filters;
  const availableSelection=snapshot?filters.selected?.filter(id=>connections.some(c=>c.id===id)):filters.selected;
  const selected=filters.selected?.length && !availableSelection?.length?undefined:availableSelection;
  const visible=selected ?? connections.map(c=>c.id);
  const focused=!client && visible.length===1?connections.find(c=>c.id===visible[0]):undefined;
  const hiddenSubcalendars=focused && focused.id===filters.subcalendarOwner?filters.hiddenSubcalendars:[];
  const subcalendarsByConnection=useCalendarSubcalendars(connections.filter(c=>c.enabled).map(c=>c.id));
  const subcalendars=focused?.enabled?subcalendarsByConnection[focused.id]?.items ?? []:[];
  const visibleEditable=client?editable:editable.filter(connection=>visible.includes(connection.id));
  const events=(snapshot?.events ?? []).filter(event=>client || event.id===highlight?.id || (visible.includes(event.calendar_id)
    && (!focused || event.details.subcalendar_ids.some(id=>!hiddenSubcalendars.includes(id)))));
  useEffect(()=>{
    if (!highlight || jumped.current===highlight) return;
    const target=calendarContent.current?.querySelector<HTMLElement>('[data-calendar-highlight]');
    if (!target) return;
    const frame=requestAnimationFrame(()=>{
      jumped.current=highlight;
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'center',inline:'center',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    });
    return ()=>cancelAnimationFrame(frame);
  },[highlight,snapshot]);
  const eventConnection=(event:CalendarEvent)=>connections.find(c=>c.id===event.calendar_id);
  const eventStyle=(event:CalendarEvent)=>{
    const items=subcalendarsByConnection[event.calendar_id]?.items;
    const colors=event.details.subcalendar_ids.flatMap(id=>items?.find(item=>item.id===id)?.color ?? []);
    return eventColorStyle([...new Set(colors)]);
  };
  function chooseCalendar(id?:string) {
    dismissPreview();
    setHighlight(undefined);
    const next=id===undefined?undefined:combine?(visible.includes(id)?visible.filter(value=>value!==id):[...visible,id]):[id];
    if ((!selected && !next) ||
      (selected && next && selected.length===next.length && selected.every((value,index)=>value===next[index]))) {
      closeCalendarPicker();
      return;
    }
    setFilters({selected:next,combine,hiddenSubcalendars:[]});
    if (id===undefined || !combine) closeCalendarPicker();
  }
  function closeCalendarPicker() {
    const picker=calendarPicker.current;
    if (!picker) return;
    picker.open=false;
    picker.querySelector('summary')?.focus();
  }
  function navigate(direction:number) {
    setHighlight(undefined);
    if (view==='Month') {
      const next=date(anchor.slice(0,7)+'-01');
      next.setUTCMonth(next.getUTCMonth()+direction);
      setAnchor(manilaDay(next));
    } else setAnchor(shift(anchor,direction*(view==='Week'?7:28)));
  }
  function jumpTo(result:CalendarSearchResult) {
    setAnchor(eventDay(result.start));
    setHighlight({...result});
    setSearch({});
  }
  async function findEvents() {
    const value=query.trim();
    if (value.length<2) return;
    const request=++searchRequest.current;
    setHighlight(undefined);
    setSearch({loading:true});
    const normalize=(text:string)=>text.toLowerCase().replace(/[\s_-]+/g,'');
    const linked=clients.find(item=>normalize(item.isb)===normalize(value));
    const params=new URLSearchParams({q:value});
    if (linked) params.set('client',linked.id);
    try {
      const response=await api<{results:CalendarSearchResult[];more:boolean}>('calendars/search?'+params);
      if (request!==searchRequest.current) return;
      if (response.results.length===1) jumpTo(response.results[0]);
      else setSearch(response);
    } catch (error) {
      if (request===searchRequest.current) setSearch({error:(error as Error).message});
    }
  }
  const save=(input:Record<string,unknown>)=>api<CalendarSaveResult>('calendars/event',input);
  async function reloadPopup(id:string) {
    setPopupResult({id,value:await api<CalendarPopup>('calendars/event?id='+encodeURIComponent(id))});
  }
  function refreshCalendar() {
    void api<CalendarSnapshot>(path).then(setSnapshot).catch(error=>setNotice(error.message));
    onChange?.();
  }
  function saved(message='Calendar change saved.') {
    setEditor(undefined);
    setNotice(message);
    refreshCalendar();
  }
  function eventSaved({sync}:CalendarSaveResult) {
    if (sync?.status==='Synced') saved('Event created in Teamup.');
    else if (sync?.status==='Failed') saved('Event saved in the CRM. '+(sync.error ?? 'Teamup could not create it.'));
    else if (sync?.status==='Pending') saved('Event saved in the CRM. Teamup sync is pending.');
    else saved();
  }
  function create(day=anchor,time?:string) {
    dismissPreview();
    const calendar=visibleEditable.length===1?visibleEditable[0]:undefined;
    const staff=calendar?.id===focused?.id?subcalendars.filter(item=>!item.readonly&&!hiddenSubcalendars.includes(item.id)):[];
    setEditor(current=>current ?? {mode:'save',day,time,calendar:calendar?.id,staff:staff.length===1?staff[0].id:undefined});
  }
  const inspect=(event:CalendarEvent)=>{
    dismissPreview();
    setEditor({id:event.id,event,mode:'inspect'});
  };
  const previewEvent=preview.target && events.find(event=>event.id===preview.target?.eventId);
  const add=visibleEditable.length>0 && <button className="primary" onClick={()=>create()}><Plus size={16}/>New event</button>;
  const renderRows=(rows:CalendarEvent[])=><ul className="record-list">{rows.map(event=>{
    const connection=eventConnection(event);
    const linked=clients.find(item=>item.id===event.client_id);
    return <li className="record calendar-agenda-entry" key={event.id} style={eventStyle(event)}><span className="record-marker visit-marker"><CalendarDays size={17}/></span>
      <div className="grow"><button className="record-title" {...preview.handlers(event.id,'agenda-'+event.id)}
        data-calendar-highlight={event.id===highlight?.id?event.id:undefined} onClick={()=>inspect(event)}>{event.details.title || 'Untitled event'}</button>
        <p className="record-meta">{connection?.name} · {eventSpan(event.details)}{linked && ' · '+linked.isb}</p>
        {event.details.who && <p className="record-meta">{event.details.who}</p>}
        {event.details.location && <p className="visit-address"><MapPin size={14}/>{event.details.location}</p>}
        {event.details.notes && <p className="record-meta calendar-notes">{event.details.notes}</p>}
        {event.sync_error && <p className="error">{event.sync_error}</p>}
      </div><span className={'badge '+(event.sync_status==='Failed'?'negative':event.sync_status==='Pending'?'warning':'positive')}>
        {event.cancelled?'Cancelled · ':''}{event.sync_status}</span>
    </li>;
  })}</ul>;
  const activePopup=popupResult?.id===eventId?popupResult:undefined;
  const activeEvent=editor?.event;
  const formConnections=activeEvent || editor?.fromVisits ? editable : visibleEditable;
  const cachedConnection=activeEvent && eventConnection(activeEvent);
  const cachedPopup:CalendarPopup|undefined=activeEvent && cachedConnection &&
    (!activePopup?.error || activePopup.error.startsWith('Apply 202612090010'))
    ?{event:activeEvent,connection:{...cachedConnection,can_edit:false},comments:[],files:[],history:[],created_at:null,updated_at:null}
    :undefined;
  const remoteChanged=!!activeEvent && !!activePopup?.value && (activePopup.value.event.revision!==activeEvent.revision ||
    !!(activePopup.value.teamup && activePopup.value.teamup.version!==activeEvent.version));
  return <>
    {legacy?.((snapshot?.events ?? []).flatMap(event=>event.visit_id?[event.visit_id]:[]))}
    {notice && <p className="notice" role="status">{notice}</p>}
    {editor?.fromVisits && snapshot && !editable.length && <p className="notice" role="status">You don’t have access to a calendar that accepts new visits.</p>}
    {!client && <>
      {focused && !focused.enabled && <p className="notice">{focused.name} is disabled. Open Teamup connections to set up its import.</p>}
      <div className="calendar-search">
        <form role="search" aria-label="Calendar events" onSubmit={event=>{event.preventDefault();void findEvents();}}>
          <label htmlFor="calendar-event-search">Search calendar events</label>
          <div className="calendar-search-controls">
            <input id="calendar-event-search" type="search" value={query} maxLength={120} placeholder="ISB number or event title"
              onChange={event=>{setQuery(event.target.value);searchRequest.current++;setSearch({});setHighlight(undefined);}}/>
            <button type="submit" disabled={search.loading || query.trim().length<2}><Search size={16} aria-hidden="true"/>Search</button>
          </div>
        </form>
        {search.loading && <p role="status">Searching calendar events…</p>}
        {search.error && <p role="alert" className="error">{search.error}</p>}
        {search.results && <>
          <p role="status">{search.results.length?(search.more?'Showing the 25 most recent matches. Refine your search to narrow the results.':`${search.results.length} matching events`):'No matching events in the past or next year.'}</p>
          {search.results.length>0 && <ul aria-label="Matching calendar events">{search.results.map(result=><li key={result.id}>
            <button type="button" onClick={()=>jumpTo(result)}><strong>{result.title || 'Untitled event'}</strong>
              <span>{dateLabel(date(eventDay(result.start)).toISOString())} · {result.calendar_name}</span></button>
          </li>)}</ul>}
        </>}
        {highlight && <p className="sr-only" role="status">Highlighted {highlight.title || 'Untitled event'} on {dateLabel(date(eventDay(highlight.start)).toISOString())}.</p>}
      </div>
      <div className="filter-bar calendar-toolbar">
        <div className="actions">
          <details className="calendar-picker" ref={calendarPicker} onBlur={event=>{
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open=false;
          }} onKeyDown={event=>{
            if (event.key!=='Escape' || !event.currentTarget.open) return;
            event.stopPropagation();
            closeCalendarPicker();
          }}>
            <summary className="button-link"><CalendarDays size={16} aria-hidden="true"/>
              {focused?.name ?? (selected?(visible.length?`${visible.length} calendars selected`:'Select calendars'):'All calendars')}
              <ChevronDown size={16} aria-hidden="true"/>
            </summary>
            <div className="calendar-picker-options" role="group" aria-label="Teamup calendars">
              <button type="button" aria-pressed={!selected} onClick={()=>chooseCalendar()}>All calendars</button>
              {connections.map(connection=><button type="button" key={connection.id}
                aria-pressed={!!(selected || combine) && visible.includes(connection.id)} onClick={()=>chooseCalendar(connection.id)}>
                <strong>{connection.name}</strong>
                <span>{connection.enabled?(connection.can_edit?'View and edit':'View only'):'Disabled'}</span>
              </button>)}
            </div>
          </details>
          <button aria-label="Previous period" onClick={()=>navigate(-1)}><ChevronLeft size={18}/></button>
          <button onClick={()=>{setHighlight(undefined);setAnchor(manilaDay());}}>Today</button>
          <button aria-label="Next period" onClick={()=>navigate(1)}><ChevronRight size={18}/></button>
          <input type="date" aria-label="Calendar date" value={anchor} onChange={e=>{if(e.target.value){setHighlight(undefined);setAnchor(e.target.value);}}}/>
          <button aria-pressed={combine} onClick={()=>setFilters({
            ...filters,selected:!combine && !selected?[]:selected,combine:!combine
          })}>Combine calendars</button>
        </div>
        <div className="actions"><div className="view-switch" aria-label="Calendar view">{(['Month','Week','Agenda'] as const).map(value=>
          <button key={value} aria-pressed={view===value} onClick={()=>setView(value)}>{value}</button>)}</div>{add}</div>
      </div>
      {subcalendars.length>0 && <section className="calendar-subcalendars" aria-labelledby="calendar-subcalendars-heading">
        <h2 id="calendar-subcalendars-heading">Sub-calendars</h2>
        <div className="calendar-subcalendar-list">
          {subcalendars.map(sub=><label key={sub.id} className="calendar-subcalendar-toggle" style={staffStyle(sub)}>
            <span className="calendar-subcalendar-check">
              <input type="checkbox" checked={!hiddenSubcalendars.includes(sub.id)} onChange={event=>{
                const {checked}=event.currentTarget;
                setFilters({selected,combine,subcalendarOwner:focused?.id,hiddenSubcalendars:checked
                  ?hiddenSubcalendars.filter(id=>id!==sub.id):[...hiddenSubcalendars,sub.id]});
              }}/>
              <Check size={13} strokeWidth={3} aria-hidden="true"/>
            </span>
            <span className="calendar-subcalendar-name">{sub.name || 'Sub-calendar '+sub.id}</span>
          </label>)}
        </div>
      </section>}
    </>}
    <div className="calendar-content" ref={calendarContent}>{client?<Section title="Calendar events linked to this ISB" action={add}>
      {events.length?renderRows(events):<Empty>No linked calendar events in the current range.</Empty>}
    </Section>:view==='Agenda'?<Section title={focused?focused.name+' agenda':'Calendar agenda'}>
      {events.length?renderRows(events):<Empty>No events in this period.</Empty>}
    </Section>:view==='Week'?<Section title={(focused?focused.name+' · ':'')+'Week of '+dateLabel(date(days[0]).toISOString())}>
      <WeekSchedule days={days} events={events} name={event=>eventConnection(event)?.name} style={eventStyle} open={inspect}
        create={visibleEditable.length>0?create:undefined} highlight={highlight?.id} preview={preview.handlers}/>
    </Section>:<Section title={new Intl.DateTimeFormat('en-PH',{month:'long',year:'numeric',timeZone:'Asia/Manila'}).format(date(anchor))}>
      <div className="calendar-mirror-scroll"><div className={'calendar-mirror-grid '+view.toLowerCase()}>
        {['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(day=><div className="calendar-mirror-weekday" key={day}>{day}</div>)}
        {days.map(day=><div className={'calendar-mirror-cell'+(day===manilaDay()?' calendar-mirror-today':'')} key={day}
          data-calendar-day={day} title={visibleEditable.length?'Double-click to create an event':undefined}
          onDoubleClick={createInCell(day,visibleEditable.length?create:undefined)}>
          <span>{day.slice(-2)}</span>
          {events.filter(event=>!event.cancelled && eventDay(event.details.start_dt)<=day && eventDay(event.details.end_dt)>=day).map(event=>
            <button key={event.id} className="calendar-mirror-entry" title="" style={eventStyle(event)} onClick={()=>inspect(event)}
              {...preview.handlers(event.id,'month-'+day+'-'+event.id)}
              data-calendar-highlight={event.id===highlight?.id && day===eventDay(event.details.start_dt)?event.id:undefined}>
              <small>{eventConnection(event)?.name}</small><strong>{event.details.title || 'Untitled event'}</strong>
              <span>{event.details.all_day?'All day':timeLabel(event.details.start_dt)} · {event.sync_status}</span>
            </button>)}
        </div>)}
      </div></div>
    </Section>}</div>
    {!editor && previewEvent && preview.target && <CalendarEventPreview id={preview.id} event={previewEvent} anchor={preview.target.anchor}
      calendar={eventConnection(previewEvent)?.name} isb={clients.find(client=>client.id===previewEvent.client_id)?.isb}
      colors={eventStyle(previewEvent)} keepOpen={preview.keepOpen} leave={preview.leave}/>}
    {editor?.mode==='save' && (!editor.fromVisits || formConnections.length>0) && <CalendarEventForm event={activeEvent} popup={activePopup?.value}
      initial={editor.day ?? anchor} initialTime={editor.time} initialCalendar={editor.calendar ?? (editor.fromVisits && formConnections.length===1?formConnections[0].id:undefined)} initialStaff={editor.staff}
      clients={clients} client={client} connections={formConnections} remoteChanged={remoteChanged}
      close={()=>setEditor(activeEvent?{id:activeEvent.id,mode:'inspect'}:undefined)} save={save} saved={eventSaved}/>}
    {editor?.mode==='inspect' && eventId && <CalendarEventDetails key={eventId} popup={activePopup?.value ?? cachedPopup}
      loading={!activePopup} error={activePopup?.error ?? ''} clients={clients} close={()=>setEditor(undefined)}
      installation={installation} installationStaff={installation && subcalendarsByConnection[installation.id]}
      edit={()=>{if(activePopup?.value) setEditor({id:eventId,mode:'save',event:activePopup.value.event});}}
      reload={()=>reloadPopup(eventId)}
      action={async input=>{
        await save(input);
        if (input.op==='mark_residential_done') {
          refreshCalendar();
          await reloadPopup(eventId).catch(()=>{});
        } else saved(input.op==='move_to_installation'?'Move queued for Teamup sync.':undefined);
      }}/>}
  </>;
}
