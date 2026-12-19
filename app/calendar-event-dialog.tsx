'use client';

import {useEffect,useRef,useState,type CSSProperties,type FormEvent,type ReactNode} from 'react';
import {ArrowRight,CalendarDays,Check,Clock3,ExternalLink,FileText,MapPin,MessageCircle,Pencil,Phone,Printer,Share2,UserRound} from 'lucide-react';
import {calendarColorText,isResidentialDoneEvent,isTeamupFollowUpCall,maxDescriptionImageBytes,maxDescriptionImages} from '../lib/calendar-model';
import type {CalendarConnection,CalendarDetails,CalendarEvent,CalendarPopup,CalendarSaveResult,InchargeField,TeamupImage,TeamupSubcalendar} from '../lib/calendar-model';
import {descriptionPhoneLinks,localVisit,manilaDay,type Client} from '../lib/model';
import {api,Field,RecordForm,uploadFile,validateFile,type UploadProgress} from './forms';
import {dateLabel,Dialog,timeLabel} from './workspace-ui';

export const eventDay=(value:string)=>value.length===10?value:manilaDay(new Date(value));
const dateTime=(value:string)=>dateLabel(value)+' '+timeLabel(value);
export function eventSpan(details:CalendarDetails) {
  if (details.all_day) {
    const start=dateLabel(details.start_dt+'T12:00:00+08:00');
    const end=dateLabel(details.end_dt+'T12:00:00+08:00');
    return (start===end?start:start+' – '+end)+' · All day';
  }
  return dateTime(details.start_dt)+' – '+(eventDay(details.start_dt)===eventDay(details.end_dt)?timeLabel(details.end_dt):dateTime(details.end_dt))+' PHT';
}

type SubcalendarResult={items:TeamupSubcalendar[];error?:string};

function useResidentialIncharge(enabled:boolean) {
  const [result,setResult]=useState<{field?:InchargeField;error?:string}>();
  useEffect(()=>{
    if (!enabled) return;
    let active=true;
    api<InchargeField>('calendars/residential-incharge').then(
      field=>{if(active) setResult({field});},
      error=>{if(active) setResult({error:(error as Error).message});}
    );
    return ()=>{active=false;};
  },[enabled]);
  return enabled?result:undefined;
}

export function useCalendarSubcalendars(connectionIds:string[]) {
  const key=connectionIds.join(',');
  const [result,setResult]=useState<Record<string,SubcalendarResult>>({});
  useEffect(()=>{
    if (!key) return;
    let active=true;
    let generation=0;
    function load() {
      if (document.hidden) return;
      const request=++generation;
      for (const connectionId of key.split(',')) {
        api<{subcalendars:TeamupSubcalendar[]}>('calendars/subcalendars?connection='+encodeURIComponent(connectionId))
          .then(data=>{
            if (active && request===generation) setResult(current=>({...current,[connectionId]:{items:data.subcalendars}}));
          })
          .catch((error:Error)=>{
            if (active && request===generation) setResult(current=>({...current,[connectionId]:{
              items:current[connectionId]?.items ?? [],error:error.message
            }}));
          });
      }
    }
    load();
    window.addEventListener('focus',load);
    const timer=window.setInterval(load,60000);
    return ()=>{active=false;window.removeEventListener('focus',load);window.clearInterval(timer);};
  },[key]);
  return result;
}

export function useSubcalendars(connectionId:string|undefined) {
  const result=useCalendarSubcalendars(connectionId?[connectionId]:[]);
  return connectionId?result[connectionId]:undefined;
}

export function staffStyle(item?:TeamupSubcalendar):CSSProperties {
  const color=item?.color;
  return color?{'--staff-color':color,'--staff-text':calendarColorText(color)} as CSSProperties:{};
}

const staffName=(item:TeamupSubcalendar|undefined,id:number)=>item?.name || 'Sub-calendar '+id;
const mapLink=(address:string)=>'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(address);

function teamupLink(connection:CalendarConnection|undefined,event?:CalendarEvent) {
  if (!connection?.staff_url || !connection.enabled) return;
  try {
    const url=new URL(connection.staff_url);
    if (url.origin!=='https://teamup.com' || !/^\/c\/[A-Za-z0-9]+(?:\/[A-Za-z0-9-]+)?\/?$/.test(url.pathname) ||
      url.username || url.password || url.search || url.hash) return;
    if (event) {
      url.searchParams.set('date',eventDay(event.details.start_dt));
      url.searchParams.set('view','d');
    }
    return url.href;
  } catch {return;}
}

function OptionalFields({popup,external,children}:{popup?:CalendarPopup;external?:string;children?:ReactNode}) {
  const repeat=popup?.teamup?.recurring || popup?.event.recurring;
  return <>
    <details className="event-section wide"><summary>Repeats</summary>
      <p>{repeat?'Repeating Teamup event. Choose one occurrence, this and future occurrences, or the whole series in Teamup.':'This event does not repeat in the CRM. Use Teamup to set up a repeating series.'}</p>
      {external && <a href={external} target="_blank" rel="noreferrer">Open in Teamup</a>}
    </details>
    <details className="event-section wide"><summary>Reminders</summary>
      <p>Teamup reminders are personal to the signed-in Teamup account. Manage them in Teamup.</p>
      {external && <a href={external} target="_blank" rel="noreferrer">Open in Teamup</a>}
    </details>
    {children}
  </>;
}

function AttachmentLinks({files}:{files:CalendarPopup['files']}) {
  return files.length>0 && <ul className="event-items">{files.map(file=><li key={file.id}>
    <a href={'/api/files/'+file.id}>{file.name}</a> <span className="muted">CRM only{file.client_linked?' · Archive '+file.archive_status.toLowerCase():''}</span>
  </li>)}</ul>;
}

const previewTypes=new Map([
  ['jpg','image/jpeg'],['jpeg','image/jpeg'],['png','image/png'],['gif','image/gif'],['webp','image/webp'],['avif','image/avif']
]);

function EventPhoto({file,type}:{file:CalendarPopup['files'][number];type:string}) {
  const [source,setSource]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    let url:string|undefined;
    async function load() {
      const response=await fetch('/api/files/'+file.id,{signal:controller.signal});
      if (!response.ok) return;
      const blob=await response.blob();
      if (controller.signal.aborted) return;
      url=URL.createObjectURL(blob.slice(0,blob.size,type));
      setSource(url);
    }
    void load().catch(()=>{});
    return ()=>{
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  },[file.id,type]);
  return source && <figure className="event-photo">
    <img src={source} alt={file.name} onError={()=>setSource('')}/>
  </figure>;
}

function TeamupPhotos({images}:{images:TeamupImage[]}) {
  return images.map(({src,alt})=><figure className="event-photo" key={src}>
    <img src={src} alt={alt} referrerPolicy="no-referrer" loading="lazy"/>
  </figure>);
}

type EventDraftProps={event?:CalendarEvent;popup?:CalendarPopup;initial:string;initialTime?:string;initialCalendar?:string;initialStaff?:number;
  connections:CalendarConnection[];clients:Client[];client?:Client;remoteChanged:boolean;close:()=>void;
  save:(input:Record<string,unknown>)=>Promise<CalendarSaveResult>;saved:(result:CalendarSaveResult)=>void};

type UploadedDescriptionImage={token:string;expires:number};
const descriptionMimeTypes=['image/png','image/jpeg','image/gif','image/webp'];

function PastedImage({file,index,remove}:{file:File;index:number;remove:()=>void}) {
  const [url,setUrl]=useState('');
  useEffect(()=>{
    const local=URL.createObjectURL(file);
    setUrl(local);
    return ()=>URL.revokeObjectURL(local);
  },[file]);
  return <li>
    {url && <img src={url} alt={'Pasted image '+(index+1)}/>}
    <button className="compact" type="button" onClick={remove} aria-label={'Remove pasted image '+(index+1)}>Remove</button>
  </li>;
}

export function CalendarEventForm({event,popup,initial,initialTime='09:00',initialCalendar,initialStaff,connections,clients,client,remoteChanged,close,save,saved}:EventDraftProps) {
  const [calendar,setCalendar]=useState(event?.calendar_id ?? initialCalendar ?? '');
  const [staff,setStaff]=useState<number[]>(event?.details.subcalendar_ids ?? (initialStaff===undefined?[]:[initialStaff]));
  const [allDay,setAllDay]=useState(event?.details.all_day ?? false);
  const firstTime=initial+'T'+initialTime;
  const hourLater=localVisit(new Date(Date.parse(firstTime+':00+08:00')+3600000).toISOString());
  const [start,setStart]=useState(event?(event.details.all_day?event.details.start_dt:localVisit(event.details.start_dt)):firstTime);
  const [end,setEnd]=useState(event?(event.details.all_day?event.details.end_dt:localVisit(event.details.end_dt)):hourLater);
  const [address,setAddress]=useState(event?.details.location ?? client?.address ?? '');
  const [files,setFiles]=useState<File[]>([]);
  const [descriptionImages,setDescriptionImages]=useState<File[]>([]);
  const uploadedImages=useRef(new Map<File,UploadedDescriptionImage & {calendar:string}>());
  const [selectedIncharge,setSelectedIncharge]=useState<string[]>();
  const [dirty,setDirty]=useState(false);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [accepted,setAccepted]=useState<string>();
  const [allowMove,setAllowMove]=useState(false);
  const busyRef=useRef(false);
  const requestId=useRef<string>(undefined);
  const pending=useRef<{result:CalendarSaveResult;comment:string;files:File[];commentSaved?:boolean}>(undefined);
  const uploads=useRef(new Map<File,UploadProgress>());
  const connection=connections.find(item=>item.id===calendar);
  const subcalendars=useSubcalendars(connection?.id);
  const moving=!!event && event.calendar_id!==calendar;
  const allowedStaff=staff.filter(id=>connection?.subcalendars.includes(id));
  const showIncharge=calendar==='residential' && (!event || event.calendar_id==='residential');
  const incharge=useResidentialIncharge(showIncharge);
  const assignment=selectedIncharge ?? popup?.incharge_ids ?? [];
  const sendIncharge=showIncharge && (!event || selectedIncharge!==undefined ||
    (event.auto_incharge_title===true && !!popup?.incharge_ids?.length));
  const existingLink=event?.client_id;
  const clientIsb=popup?.client_isb ?? clients.find(item=>item.id===existingLink)?.isb ?? (!event?client?.isb:undefined);
  const canChooseClient=!event || (event.client_id===null && !popup?.files.length && !event.visit_id);

  function closeDraft() {
    if (busyRef.current) return;
    if ((dirty || accepted) && !window.confirm(accepted?'Close this dialog and discard any unfinished comments or uploads?':'Discard unsaved changes?')) return;
    if (pending.current) saved(pending.current.result);
    else close();
  }

  function toggleAllDay(checked:boolean) {
    setAllDay(checked);
    if (checked) {setStart(start.slice(0,10));setEnd(end.slice(0,10));}
    else {setStart(start.slice(0,10)+'T09:00');setEnd(end.slice(0,10)+'T10:00');}
  }

  function addDescriptionImages(images:File[]) {
    if (!images.length) return;
    if (images.some(file=>!descriptionMimeTypes.includes(file.type))) {setError('Use PNG, JPEG, GIF or WebP for description images.');return;}
    if (images.some(file=>!file.size || file.size>maxDescriptionImageBytes)) {setError('Each description image must be 10 MB or smaller.');return;}
    if (descriptionImages.length+images.length>maxDescriptionImages) {setError('You can add up to five description images per save.');return;}
    setDirty(true);
    setError('');
    setDescriptionImages([...descriptionImages,...images]);
  }

  async function uploadDescriptionImages(calendarId:string,draft:string) {
    const tokens:string[]=[];
    for (const file of descriptionImages) {
      const existing=uploadedImages.current.get(file);
      if (existing?.calendar===calendarId && existing.expires>Date.now()+30_000) {tokens.push(existing.token);continue;}
      const query=new URLSearchParams({calendar:calendarId,draft});
      if (event) query.set('event',event.id);
      const result=await fetch('/api/calendars/description-image?'+query,{method:'POST',headers:{'Content-Type':file.type},body:file});
      const reply=await result.json().catch(()=>null);
      if (!result.ok || typeof reply?.token!=='string') throw new Error(reply?.error ?? 'The description image could not be uploaded.');
      uploadedImages.current.set(file,{token:reply.token,expires:reply.expires,calendar:calendarId});
      tokens.push(reply.token);
    }
    return tokens;
  }

  async function submit(form:FormEvent<HTMLFormElement>) {
    form.preventDefault();
    if (busyRef.current || (remoteChanged && !pending.current)) return;
    const values=new FormData(form.currentTarget);
    busyRef.current=true;setBusy(true);setError('');
    try {
      if (!pending.current) {
        const title=String(values.get('title') ?? '').trim();
        if (!title || !connection || !allowedStaff.length) throw new Error('Enter a title and choose a main calendar and staff sub-calendar.');
        if (!start || !end || (allDay?end<start:end<=start)) throw new Error('Choose a valid From and To range.');
        if (calendar==='residential' && !address.trim()) throw new Error('Enter the Residential event location in WHERE.');
        if (sendIncharge) {
          const field=incharge?.field;
          if (!field) throw new Error(incharge?.error ?? 'Wait for the INCHARGE choices to load.');
          if (assignment.length<field.min || (field.max>0 && assignment.length>field.max)) {
            throw new Error(field.max===1?'Choose one person for INCHARGE.':'Choose the required INCHARGE options.');
          }
        }
        files.forEach(validateFile);
        const format=(value:string)=>allDay?value:value+':00+08:00';
        if (!event) requestId.current ??= crypto.randomUUID();
        if (moving && descriptionImages.length) throw new Error('Save the description images before moving the event.');
        const imageTokens=descriptionImages.length?await uploadDescriptionImages(connection.id,event?.id ?? requestId.current!):[];
        const newLink=!event?client?.id:undefined;
        const result=await save({op:'save',id:event?.id,revision:event?.revision,calendar_id:connection.id,
          request_id:requestId.current,
          ...(imageTokens.length?{description_images:imageTokens}:{}),
          ...(sendIncharge?{incharge_ids:assignment}:{}),
          ...(newLink?{client_id:newLink}:canChooseClient && !clientIsb?{client_id:String(values.get('client') ?? '')||null}:{}),
          confirmed:values.has('move'),
          details:{title,start_dt:format(start),end_dt:format(end),all_day:allDay,location:address,
            who:String(values.get('who') ?? ''),notes:String(values.get('notes') ?? ''),subcalendar_ids:allowedStaff}});
        pending.current={result,comment:String(values.get('comment') ?? '').trim(),files};
        setAccepted(result.id);
      }
      const item=pending.current;
      if (item.comment && !item.commentSaved) {
        await api('calendars/comment',{id:item.result.id,content:item.comment});
        item.commentSaved=true;
      }
      for (const file of item.files) await uploadFile(file,{op:'calendar_event_file_prepare',event_id:item.result.id},uploads.current.get(file),
        progress=>uploads.current.set(file,progress));
      saved(item.result);
    } catch (issue) {setError((issue as Error).message);}
    finally {busyRef.current=false;setBusy(false);}
  }

  return <Dialog title={event?'Edit event':'New event'} kind="event-popup" close={closeDraft}>
    <form onSubmit={submit} onChange={()=>setDirty(true)} className="event-form">
      {remoteChanged && !accepted && <p className="notice" role="status">A newer Teamup version is available. Your draft is still here. Close this form and reopen the event to review the latest version before editing.</p>}
      {accepted && <p className="notice">The event was saved. Retry to finish any remaining comments or uploads.</p>}
      <fieldset className="form-grid event-fields" disabled={busy || !!accepted}>
        <Field title="Title" wide><input name="title" defaultValue={event?.details.title} required maxLength={255} autoFocus/></Field>
        <fieldset className="wide form-grid event-schedule"><legend>Schedule · Philippine time</legend>
          <Field title="From"><input name="start" type={allDay?'date':'datetime-local'} value={start} required
            onChange={e=>{const value=e.target.value;setStart(value);if(value && !allDay && (!end || end<=value)) setEnd(localVisit(new Date(Date.parse(value+':00+08:00')+3600000).toISOString()));}}/></Field>
          <Field title="To"><input name="end" type={allDay?'date':'datetime-local'} value={end} required onChange={e=>setEnd(e.target.value)}/></Field>
          {!event?.visit_id && <label className="checkbox wide"><input type="checkbox" checked={allDay} onChange={e=>toggleAllDay(e.target.checked)}/>All day</label>}
        </fieldset>
        <Field title="Main calendar"><select value={calendar} disabled={!!event && !allowMove} required onChange={e=>{setCalendar(e.target.value);setStaff([]);}}>
          <option value="">Choose a calendar</option>{connections.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
        </select></Field>
        {clientIsb || existingLink || event?.visit_id || (event && event.client_id===undefined)
          ? <div className="field"><span>Client ISB</span><strong>{clientIsb ?? 'Linked client'}</strong></div>
          : canChooseClient && <Field title="Link to client"><select name="client" defaultValue="">
            <option value="">Internal event</option>{clients.map(c=><option key={c.id} value={c.id}>{c.isb} · {c.name}</option>)}
          </select></Field>}
        <fieldset className="wide"><legend>Staff sub-calendars</legend>
          {!connection && <p className="muted">Choose a main calendar first.</p>}
          {!!connection && !subcalendars && <p className="muted" role="status">Loading staff sub-calendars…</p>}
          {subcalendars?.error && <p className="error" role="alert">{subcalendars.error}</p>}
          <div className="event-staff">{subcalendars?.items.map(item=><label className="checkbox staff-label" key={item.id} style={staffStyle(item)}>
            <input type="checkbox" checked={staff.includes(item.id)} disabled={item.readonly}
              onChange={e=>setStaff(e.target.checked?[...staff,item.id]:staff.filter(id=>id!==item.id))}/>{staffName(item,item.id)}{item.readonly?' · View only':''}
          </label>)}</div>
        </fieldset>
        {showIncharge && <fieldset className="wide"><legend>INCHARGE{incharge?.field?.min?' (required)':''}</legend>
          {!incharge && <p role="status">Loading INCHARGE choices…</p>}
          {incharge?.error && <p className="error" role="alert">{incharge.error}</p>}
          <div className="event-staff">{incharge?.field?.options.filter(item=>item.active || assignment.includes(item.id)).map(item=>
            <label key={item.id} className="checkbox staff-label" style={item.color?{borderInlineStartColor:item.color}:undefined}>
              <input type="checkbox" checked={assignment.includes(item.id)}
                onChange={e=>setSelectedIncharge(e.target.checked
                  ? incharge.field?.max===1?[item.id]:[...assignment,item.id]
                  : assignment.filter(id=>id!==item.id))}/>
              {item.emoji && <span aria-hidden="true">{item.emoji}</span>}{item.name}
            </label>)}</div>
        </fieldset>}
        <Field title="Who"><input name="who" maxLength={255} defaultValue={event?.details.who}/></Field>
        <div className="event-location"><Field title="Where" hint={calendar==='residential'?'Required':undefined}><input value={address}
          required={calendar==='residential'} placeholder="Address or coordinates" maxLength={255} onChange={e=>setAddress(e.target.value)}/></Field>
          {address.trim() && <a href={mapLink(address.trim())} target="_blank" rel="noreferrer">Show on map</a>}</div>
        <div className="wide">
          <Field title="Description" hint={popup?.teamup?.description_has_links?'Edit existing links and media in Teamup':undefined}>
            <textarea name="notes" rows={4} maxLength={10000} readOnly={popup?.teamup?.description_has_links} defaultValue={event?.details.notes}
              aria-describedby="description-image-instructions" onPaste={event=>{
                const images=Array.from(event.clipboardData.files).filter(file=>file.type.startsWith('image/'));
                if (images.length) {event.preventDefault();addDescriptionImages(images);}
              }}/>
          </Field>
          <p id="description-image-instructions" className="muted record-meta">Paste an image here or choose an image to include it in the Teamup description.</p>
          <Field title="Choose description images"><input type="file" accept={descriptionMimeTypes.join(',')} multiple onChange={event=>{
            addDescriptionImages(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value='';
          }}/></Field>
          {!!descriptionImages.length && <ul className="description-image-previews" aria-label="Pasted description images">
            {descriptionImages.map((file,index)=><PastedImage key={index} file={file} index={index}
              remove={()=>{uploadedImages.current.delete(file);setDescriptionImages(descriptionImages.filter((_,i)=>i!==index));}}/>)}
          </ul>}
        </div>
        <OptionalFields popup={popup} external={teamupLink(connection,event)}>
          <details className="event-section wide"><summary>Comments · CRM only</summary>
            <Field title="Add a comment"><textarea name="comment" rows={2} maxLength={2000}/></Field>
            <p>Manage Teamup comments in Teamup.</p>
          </details>
          <details className="event-section wide"><summary>Attachments · CRM only{files.length>0?' ('+files.length+')':''}</summary>
            <AttachmentLinks files={popup?.files ?? []}/>
            <Field title="Choose files"><input type="file" multiple onChange={e=>setFiles(Array.from(e.target.files ?? []))}/></Field>
            {files.length>0 && <ul className="event-items">{files.map((file,index)=><li key={index}>{file.name}</li>)}</ul>}
            <p>Files stay private in the CRM. Photos and documents on ISB-linked events also appear on the client card and enter the archive queue.</p>
          </details>
        </OptionalFields>
        <details className="event-section wide"><summary>Options</summary>
          {teamupLink(connection,event) && <p><a href={teamupLink(connection,event)} target="_blank" rel="noreferrer">Open in Teamup</a></p>}
          {!!event && !allowMove && connections.length>1 && <button type="button" onClick={()=>setAllowMove(true)}>Move to another main calendar</button>}
          {!event && <p>Choose the destination calendar and staff above.</p>}
        </details>
        {moving && <label className="checkbox wide"><input type="checkbox" name="move" required/>
          Confirm a move. Teamup assigns a new event ID in the destination calendar.</label>}
      </fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      <footer className="event-actions actions">
        <button className="primary" type="submit" disabled={busy || (remoteChanged && !accepted)}>{busy?'Saving…':accepted?'Retry remaining items':'Save event'}</button>
        <button type="button" onClick={closeDraft} disabled={busy}>Cancel</button>
      </footer>
    </form>
  </Dialog>;
}

export type TeamupFollowUp = {id:string;date:string};

export function CalendarEventSummary({popup,isb,onFollowUp}:{popup:CalendarPopup;isb?:string;onFollowUp?:(followUp:TeamupFollowUp|null)=>void}) {
  const {event,connection}=popup;
  const subcalendars=useSubcalendars(connection.enabled?connection.id:undefined);
  const phoneLinks=descriptionPhoneLinks(event.details.notes);
  const confirmed=event.baseline ?? event.details;
  const followUpDate=!event.cancelled && event.sync_status==='Synced' && event.teamup_id
    && subcalendars?.items.some(item=>confirmed.subcalendar_ids.includes(item.id) && isTeamupFollowUpCall(item.name))
    ? confirmed.start_dt : undefined;
  useEffect(()=>{
    onFollowUp?.(followUpDate?{id:event.id,date:followUpDate}:null);
    return ()=>onFollowUp?.(null);
  },[event.id,followUpDate,onFollowUp]);
  return <div className="event-summary">
    <p className="event-when"><Clock3 size={16} aria-hidden="true"/>{eventSpan(event.details)}</p>
    <div className="event-calendar"><CalendarDays size={16} aria-hidden="true"/><strong>{connection.name}</strong>
      <span className={'badge '+(event.sync_status==='Synced'?'positive':event.sync_status==='Failed'?'negative':'warning')}>
        {event.cancelled?'Cancelled · ':''}{event.sync_status}
      </span>
    </div>
    <div className="event-staff">{event.details.subcalendar_ids.map(id=>{
      const item=subcalendars?.items.find(sub=>sub.id===id);
      return <span className="staff-label" style={staffStyle(item)} key={id}>{staffName(item,id)}</span>;
    })}</div>
    {!!phoneLinks.length && <div className="event-staff event-contact-links" aria-label="Phone numbers in description">
      {phoneLinks.map(({label,href})=><a key={href} className="button-link compact" href={href} aria-label={'Call '+label}>
        <Phone size={15} aria-hidden="true"/>{label}</a>)}
    </div>}
    {isb && <p className="muted">ISB {isb}</p>}
  </div>;
}

export function CalendarEventInformation({popup,commentAction,children}:{popup:CalendarPopup;commentAction?:ReactNode;children?:ReactNode}) {
  const {event}=popup;
  const incharge=useResidentialIncharge(event.calendar_id==='residential' && !!popup.incharge_ids?.length);
  const inchargeNames=popup.incharge_ids?.map(id=>incharge?.field?.options.find(option=>option.id===id)?.name ?? id);
  const external=event.teamup_id && !event.cancelled?teamupLink(popup.connection,event):undefined;
  const photos=popup.files.flatMap(file=>{
    const type=previewTypes.get(file.name.slice(file.name.lastIndexOf('.')+1).toLowerCase());
    return type?[<EventPhoto key={file.id} file={file} type={type}/>]:[];
  });
  const teamupPhotos=popup.teamup?.images ?? [];
  const comments=[...popup.comments.map(item=>({...item,source:'CRM' as const})),
    ...(popup.teamup?.comments ?? []).map(item=>({...item,source:'Teamup' as const}))]
    .sort((first,second)=>Date.parse(first.created_at)-Date.parse(second.created_at));
  return <>
    <dl className="event-description">
      {!!inchargeNames?.length && <div><dt><UserRound size={16} aria-hidden="true"/>INCHARGE</dt>
        <dd>{!incharge?'Loading INCHARGE…':inchargeNames.join(', ')}</dd></div>}
      {event.details.who && <div><dt><UserRound size={16} aria-hidden="true"/>Who</dt><dd>{event.details.who}</dd></div>}
      {event.details.location && <div><dt><MapPin size={16} aria-hidden="true"/>Where</dt>
        <dd>{event.details.location} <a href={mapLink(event.details.location)} target="_blank" rel="noreferrer">Show on map</a></dd>
      </div>}
      {(event.details.notes || photos.length>0 || teamupPhotos.length>0) && <div><dt><FileText size={16} aria-hidden="true"/>Description</dt><dd>
        {event.details.notes && <p className="calendar-notes">{event.details.notes}</p>}
        <TeamupPhotos images={teamupPhotos}/>
        {photos}
      </dd></div>}
    </dl>
    <details className="event-comments" open>
      <summary><MessageCircle size={16} aria-hidden="true"/>Comments <span>{comments.length}</span></summary>
      <div className="event-comment-tools">
        {popup.teamup?.comments_enabled && external && <a href={external} target="_blank" rel="noreferrer">View comments in Teamup</a>}
        {commentAction}
      </div>
      {comments.length>0 && <ul className="event-comment-list">{comments.map(item=><li key={item.source+'-'+item.id}>
        <div className="event-comment-author"><UserRound size={15} aria-hidden="true"/><strong>{item.actor}</strong>
          {item.source==='Teamup' && <small className="muted">Teamup</small>}<time dateTime={item.created_at}>{dateTime(item.created_at)}</time>
        </div>
        {item.body && <div className="calendar-notes">{item.body}</div>}
        {item.source==='Teamup' && <TeamupPhotos images={item.images}/>}
      </li>)}</ul>}
      {children}
    </details>
  </>;
}

export function CalendarEventAttachments({popup}:{popup:CalendarPopup}) {
  const external=popup.event.teamup_id && !popup.event.cancelled?teamupLink(popup.connection,popup.event):undefined;
  return <details className="event-section"><summary>Attachments</summary>
    {popup.teamup?.attachment_count!==undefined && <p>Teamup attachments · {popup.teamup.attachment_count}
      {popup.teamup.attachment_count>0 && external && <> · <a href={external} target="_blank" rel="noreferrer">Open in Teamup to view</a></>}
    </p>}
    {popup.files.length?<AttachmentLinks files={popup.files}/>:<p>No CRM attachments.</p>}
  </details>;
}

function InstallationMove({event,destination,subcalendars,back,action}: {
  event:CalendarEvent;destination:CalendarConnection;subcalendars?:SubcalendarResult;back:()=>void;
  action:(input:Record<string,unknown>)=>Promise<void>;
}) {
  const staff=subcalendars?.items.filter(item=>!item.readonly) ?? [];
  const [selected,setSelected]=useState<number[]>();
  const selection=selected ?? (staff.length===1?[staff[0].id]:[]);
  return <Dialog title="Move to Installation" kind="event-popup" close={back}>
    <p>{event.details.title}</p>
    <p>Teamup will remove the Residential event after verifying its copy in {destination.name}.</p>
    <RecordForm label="Confirm move" pendingLabel="Queuing move…" disabled={!selection.length}
      submit={()=>action({op:'move_to_installation',id:event.id,revision:event.revision,subcalendar_ids:selection,confirmed:true})}>
      <fieldset className="wide"><legend>Installation staff sub-calendars</legend>
        {!subcalendars && <p role="status">Loading staff sub-calendars…</p>}
        {subcalendars?.error && <p role="alert">{subcalendars.error}</p>}
        {subcalendars && !subcalendars.error && !staff.length && <p>No writable Installation sub-calendars are available.</p>}
        {staff.map(item=><label className="checkbox staff-label" key={item.id} style={staffStyle(item)}>
          <input type="checkbox" checked={selection.includes(item.id)} onChange={e=>setSelected(
            e.target.checked?[...selection,item.id]:selection.filter(id=>id!==item.id))}/>{item.name}
        </label>)}
      </fieldset>
    </RecordForm>
    <button type="button" onClick={back}>Back to event</button>
  </Dialog>;
}

export function CalendarEventDetails({popup,loading,error,close,edit,action,reload,clients,installation,installationStaff}: {
  popup?:CalendarPopup;loading:boolean;error:string;close:()=>void;edit:()=>void;action:(input:Record<string,unknown>)=>Promise<void>;
  reload:()=>Promise<void>;clients:Client[];installation?:CalendarConnection;installationStaff?:SubcalendarResult;
}) {
  const event=popup?.event;
  const [notice,setNotice]=useState('');
  const [share,setShare]=useState('');
  const [comment,setComment]=useState('');
  const [writingComment,setWritingComment]=useState(false);
  const [movingToInstallation,setMovingToInstallation]=useState(false);
  const [markingDone,setMarkingDone]=useState(false);
  const [markDoneError,setMarkDoneError]=useState('');
  const external=event?.teamup_id && !event.cancelled?teamupLink(popup?.connection,event):undefined;
  const remoteChanged=!!popup?.teamup && popup.teamup.version!==event?.version;
  const canWrite=!!popup?.connection.can_edit && !event?.cancelled;
  const hasUnmanagedAttachments=popup?.teamup?.unmanaged_attachments ?? !!popup?.teamup?.attachment_count;
  const canEdit=canWrite && !event?.recurring && !popup?.teamup?.recurring && !popup?.teamup?.readonly && !hasUnmanagedAttachments;
  const canUpdateResidential=!!event && event.calendar_id==='residential' && !!popup?.connection.writes_enabled &&
    canEdit && !remoteChanged && event.sync_status==='Synced' && !!event.teamup_id;
  const done=!!event && isResidentialDoneEvent(event);
  const canMoveToInstallation=canUpdateResidential && !!installation && done;
  const changedLabels:Record<string,string>={title:'title',start_dt:'start time',end_dt:'end time',all_day:'all-day setting',
    location:'where',who:'who',notes:'description',subcalendar_ids:'staff sub-calendars'};
  async function shareEvent() {
    if (!event) return;
    const url=new URL('/',window.location.origin);
    url.searchParams.set('calendarEvent',event.id);
    try {await navigator.clipboard.writeText(url.href);setNotice('Authenticated CRM link copied.');}
    catch {setShare(url.href);}
  }
  async function markDone() {
    if (!event || markingDone) return;
    setMarkingDone(true);
    setMarkDoneError('');
    try {
      await action({op:'mark_residential_done',id:event.id,revision:event.revision});
      setNotice('DONE update queued for Teamup sync.');
    } catch (error) {setMarkDoneError((error as Error).message);}
    finally {setMarkingDone(false);}
  }

  if (movingToInstallation && canMoveToInstallation && event && installation) {
    return <InstallationMove event={event} destination={installation} subcalendars={installationStaff}
      back={()=>setMovingToInstallation(false)} action={action}/>;
  }
  return <Dialog title={event?.details.title || 'Calendar event'} kind="event-popup" className="event-detail-dialog" close={close}>
    {loading && !event && <p role="status">Loading event…</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {popup && event && <>
      <div className="event-overview">
        <CalendarEventSummary popup={popup} isb={popup.client_isb ?? clients.find(client=>client.id===event.client_id)?.isb}/>
        <div className="event-toolbar" aria-label="Event actions">
          {canEdit && !remoteChanged && event.sync_status==='Synced' && <button className="primary" disabled={markingDone} onClick={edit}><Pencil size={15} aria-hidden="true"/>Edit event</button>}
          {canUpdateResidential && !done && <button disabled={markingDone} onClick={()=>void markDone()}>
            <Check size={15} aria-hidden="true"/>{markingDone?'Marking DONE…':'Mark as DONE'}</button>}
          {canMoveToInstallation && <button onClick={()=>setMovingToInstallation(true)}><ArrowRight size={15} aria-hidden="true"/>Move to Installation</button>}
          <button onClick={()=>window.print()}><Printer size={15} aria-hidden="true"/>Print</button>
          <button onClick={()=>void shareEvent()}><Share2 size={15} aria-hidden="true"/>Share</button>
          {external && <a href={external} target="_blank" rel="noreferrer"><ExternalLink size={15} aria-hidden="true"/>Open in Teamup</a>}
        </div>
      </div>
      {notice && <p role="status" className="notice">{notice}</p>}
      {markDoneError && <p className="error" role="alert">{markDoneError}</p>}
      {share && <Field title="Authenticated CRM link"><input readOnly value={share} onFocus={e=>e.target.select()}/></Field>}
      {event.sync_error && <p className="error" role="alert">{event.sync_error}</p>}
      {remoteChanged && event.sync_status==='Synced' && <p className="notice" role="status">Teamup has a newer version. It will appear after the CRM imports it.</p>}
      {hasUnmanagedAttachments && <p className="notice">Edit this event in Teamup to preserve its Teamup attachments.</p>}
      {event.conflict && <div className="notice"><strong>{event.conflict.partial?'Move needs attention':'Sync conflict'}</strong>
        <p>CRM · {event.details.title} · {eventSpan(event.details)}</p>
        {event.conflict.details && <p>Teamup · {event.conflict.details.title} · {eventSpan(event.conflict.details)}</p>}
        {event.conflict.cancelled && <p>Teamup reports that this event is unavailable.</p>}
      </div>}
      <CalendarEventInformation popup={popup} commentAction={canWrite && <button type="button" className="text-link"
        aria-expanded={writingComment} onClick={()=>setWritingComment(value=>!value)}>{writingComment?'Close editor':'Add comment'}</button>}>
        {canWrite && writingComment && <RecordForm label="Post comment" disabled={!comment.trim()} submit={async values=>{
            await api('calendars/comment',{id:event.id,content:String(values.get('comment'))});
            setComment('');
            setWritingComment(false);
            await reload().then(()=>setNotice('Comment posted.')).catch(()=>setNotice('Comment posted. Reopen the event to refresh comments.'));
          }}><Field title="CRM comment" wide><textarea name="comment" rows={2} maxLength={2000} value={comment}
            onChange={e=>setComment(e.target.value)} required/></Field></RecordForm>}
      </CalendarEventInformation>
      <OptionalFields popup={popup} external={external}>
        <CalendarEventAttachments popup={popup}/>
      </OptionalFields>
      {(popup.created_at || popup.updated_at || popup.teamup?.created_at || popup.teamup?.updated_at) && <details className="event-section">
        <summary>Show Changes{popup.teamup?.updated_at?' · Teamup updated '+dateTime(popup.teamup.updated_at):
          popup.updated_at?' · CRM updated '+dateTime(popup.updated_at):''}</summary>
        {popup.teamup && <p>Teamup{popup.teamup.created_at?' · Created '+dateTime(popup.teamup.created_at):''}
          {popup.teamup.updated_at?' · Updated '+dateTime(popup.teamup.updated_at):''}{external && <> · <a href={external} target="_blank" rel="noreferrer">Teamup history</a></>}</p>}
        <p>CRM{popup.created_at?' · First recorded '+dateTime(popup.created_at):''}{popup.updated_at?' · Updated '+dateTime(popup.updated_at):''}</p>
        {popup.history.length>0 && <ul className="event-items">{popup.history.map(item=><li key={item.id}>
          {dateTime(item.created_at)} · {item.actor ?? 'Calendar sync'} · {item.action==='insert'?'Event added':'Event updated'}
          {item.previous_status && item.previous_status!==item.current_status?' · '+item.previous_status+' → '+item.current_status:''}
          {item.action==='update' && item.changed_fields.length>0?' · '+item.changed_fields.map(key=>changedLabels[key] ?? key).join(', '):''}
          {item.previous_start && item.previous_start!==item.current_start && item.current_start?' · Rescheduled to '+
            (item.current_start.length===10?dateLabel(item.current_start+'T12:00:00+08:00'):dateTime(item.current_start)):''}
        </li>)}</ul>}
      </details>}
      {canWrite && <details className="event-section"><summary>Options</summary>
        {canEdit && event.sync_status==='Synced' && <RecordForm label="Cancel event" submit={()=>action({op:'cancel',id:event.id,revision:event.revision,confirmed:true})}>
          <label className="checkbox wide"><input type="checkbox" required/>Confirm removal from Teamup</label>
        </RecordForm>}
        {event.sync_status==='Failed' && <RecordForm label={event.conflict && !event.conflict.partial?'Load Teamup version':'Retry sync'}
          submit={()=>action({op:event.conflict && !event.conflict.partial?'accept_remote':'retry',id:event.id,revision:event.revision})}>{null}</RecordForm>}
      </details>}
    </>}
  </Dialog>;
}
