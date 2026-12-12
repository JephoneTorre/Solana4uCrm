import {createHmac} from 'node:crypto';
import {z} from 'zod';
import {calendarIds,type CalendarConnection,type CalendarDetails,type CalendarEvent,type CalendarPopup,type CalendarSearchResult,type CalendarSnapshot,type CalendarSyncActivity,type TeamupComment,type TeamupImage} from './calendar-model';
import {manilaDay,roles} from './model';
import {automation,editableExtras,html,notesHtml,plainHtml,plainNotes,teamupEvent} from './integrations';
import {demo,demoQuery,env,HttpError,liveAdmin,rpc,safeEqual,type EmployeeSession} from './server';
import {directTeamup,requestTeamup,teamupColor,type TeamupRequest} from './teamup-api';

const id=z.enum(calendarIds);
const day=z.iso.date();
const offset=z.iso.datetime({offset:true});
const destinations=z.array(z.number().int().positive().max(2147483647)).min(1).max(50);
const detailsSchema=z.object({
  title:z.string().trim().min(1).max(255),start_dt:z.string(),end_dt:z.string(),all_day:z.boolean(),
  location:z.string().trim().max(255),who:z.string().trim().max(255),notes:z.string().max(10000),subcalendar_ids:destinations
}).refine(d=>d.all_day
  ? day.safeParse(d.start_dt).success && day.safeParse(d.end_dt).success && d.end_dt>=d.start_dt
  : offset.safeParse(d.start_dt).success && offset.safeParse(d.end_dt).success && Date.parse(d.end_dt)>Date.parse(d.start_dt),
  'Enter a valid event start and end');
const eventInput=z.discriminatedUnion('op',[
  z.object({op:z.literal('save'),id:z.uuid().optional(),revision:z.uuid().optional(),request_id:z.uuid().optional(),calendar_id:id,
    client_id:z.uuid().nullable().optional(),confirmed:z.boolean().optional(),details:detailsSchema}),
  z.object({op:z.literal('cancel'),id:z.uuid(),revision:z.uuid(),confirmed:z.literal(true)}),
  z.object({op:z.literal('retry'),id:z.uuid(),revision:z.uuid()}),
  z.object({op:z.literal('accept_remote'),id:z.uuid(),revision:z.uuid()})
]);
const configuration=z.object({
  id,provider_id:z.string().trim().regex(/^[A-Za-z0-9]+$/).max(100).nullable(),
  staff_url:z.url().max(256).nullable(),subcalendars:destinations.or(z.tuple([])),
  enabled:z.boolean(),writes_enabled:z.boolean(),past_days:z.number().int().min(0).max(365),
  future_days:z.number().int().min(0).max(365),view_roles:z.array(z.enum(roles)).max(4),edit_roles:z.array(z.enum(roles)).max(4)
});
const remoteId=z.string().regex(/^[A-Za-z0-9_-]{1,150}$/);
const secretsSchema=z.partialRecord(id,z.object({calendarKey:z.string().regex(/^[A-Za-z0-9]+$/),webhookSecret:z.string().min(1).optional()}));
function secrets(connection:string) {
  if (demo()) return {calendarKey:connection,webhookSecret:'mock-'+connection};
  try {return secretsSchema.parse(JSON.parse(process.env.TEAMUP_CONNECTION_SECRETS || '{}'))[connection as typeof calendarIds[number]];}
  catch {throw new HttpError(503,'Teamup connection credentials are invalid.');}
}
const writesEnabled=()=>demo() || process.env.TEAMUP_MIRROR_WRITES==='true';
export function requireCalendarWrites() {
  if (!writesEnabled()) throw new HttpError(403,'Teamup writes are disabled on this server.');
}
function workerConfigurationError() {
  if (demo()) return;
  const missing=['SUPABASE_SERVICE_ROLE_KEY','CRM_WORKER_TOKEN'].filter(name=>!process.env[name]?.trim());
  if (missing.length) return 'Calendar worker configuration is missing '+missing.join(' and ')+'.';
}
type Job = {id:string;lease_token:string;attempts:number;kind:'calendar-read'|'calendar-scan'|'calendar-write';
  event:CalendarEvent|null;connection:CalendarConnection;destination:CalendarConnection|null;
  payload:{operation?:'create'|'update'|'cancel'|'move';remote_id?:string;removed?:boolean;first_day?:string;last_day?:string;
    changed_since?:number;create_attempted?:boolean;copied_id?:string;copied_version?:string;remove_attempted?:boolean}};
type TeamupEvent=z.infer<typeof teamupEvent>;
type Operation='list'|'changes'|'subcalendars'|'lookup'|'get'|'create'|'update'|'delete';
type Result={status:number;body?:{event?:unknown;events?:unknown;subcalendars?:unknown;error?:{id?:string}}};
type TransportInput=TeamupRequest & {remote_id?:string};

async function mockTransport(connection:string,input:TransportInput):Promise<Result> {
  const id=input.id;
  const returning=" returning data||jsonb_build_object('id',event_id,'version',version::text) event";
  switch (input.operation) {
    case 'list':case 'changes':case 'lookup': {
      const records=await demoQuery<{event:unknown}>(
        "select data||jsonb_build_object('id',event_id,'version',version::text,'delete_dt',case when deleted then 'deleted' else null end) event from demo_calendar_teamup where calendar_id=$1 and "+
        (input.operation==='changes'?'changed_at>=to_timestamp($2)':"not deleted and left(data->>'start_dt',10)<=$3 and left(data->>'end_dt',10)>=$2"),
        input.operation==='changes'?[connection,input.changed_since]:[connection,input.start_day,input.end_day]);
      return {status:200,body:{events:records.map(row=>row.event)}};
    }
    case 'subcalendars': return {status:200,body:{subcalendars:connection==='general'
      ? [{id:1,name:'JESSA',color:'#775293'},{id:2,name:'Office',color:32}]
      : [{id:1,name:'Field work'},{id:2,name:'Office'}]}};
    case 'get': {
      const [row]=await demoQuery<{event:unknown}>("select data||jsonb_build_object('id',event_id,'version',version::text) event from demo_calendar_teamup where calendar_id=$1 and event_id=$2 and not deleted",[connection,id]);
      return row?{status:200,body:row}:{status:404};
    }
    case 'create': {
      const [row]=await demoQuery<{event:unknown}>('insert into demo_calendar_teamup(calendar_id,data) values($1,$2)'+returning,[connection,input.event]);
      return {status:201,body:row};
    }
    case 'update': {
      const [row]=await demoQuery<{event:unknown}>("update demo_calendar_teamup set data=data||$3::jsonb,version=version+1,changed_at=now() where calendar_id=$1 and event_id=$2 and version::text=$4 and not deleted"+returning,
        [connection,id,input.event,input.event?.version]);
      return row?{status:200,body:row}:{status:409};
    }
    case 'delete': {
      const rows=await demoQuery("update demo_calendar_teamup set deleted=true,version=version+1,changed_at=now() where calendar_id=$1 and event_id=$2 and version::text=$3 and not deleted returning event_id",
        [connection,id,input.event?.version]);
      return {status:rows.length?200:409};
    }
  }
}
class SyncIssue extends Error {
  constructor(message:string,readonly conflict?:Record<string,unknown>,readonly clearCreate=false) {super(message);}
}
async function transport(connection:CalendarConnection,input:TransportInput):Promise<Result> {
  const credential=secrets(connection.id);
  if (!connection.enabled || !credential) throw new SyncIssue('Calendar is disabled or its server credentials are missing.');
  if (demo()) return mockTransport(connection.id,input);
  if (directTeamup()) return requestTeamup(credential.calendarKey,env('TEAMUP_API_KEY'),input);
  return automation('crm-calendar-mirror',{...input,calendar:credential.calendarKey});
}
function ensureSuccess(result:Result,operation:Operation) {
  if (!Number.isInteger(result.status) || result.status<200 || result.status>=300) {
    if ([400,401,403,404,422].includes(result.status)) throw new SyncIssue('Teamup rejected '+operation+' (HTTP '+result.status+'). Check calendar configuration and permissions.',undefined,operation==='create');
    throw new Error('Teamup '+operation+' returned HTTP '+result.status+'.');
  }
}
function dateOf(value:string) {return /^\d{4}-\d{2}-\d{2}$/.test(value)?value:manilaDay(new Date(value));}
function recurring(event:TeamupEvent) {return !!(event.rrule || event.ristart_dt || event.series_id || event.id.includes('-rid-'));}
const linkedDescription=(event:TeamupEvent)=>/<(?:a|img|video|audio|iframe|object|embed)\b/i.test(notesHtml(event));
const teamupComment=z.object({
  id:z.union([z.string().min(1),z.number().int()]).transform(String),
  name:z.string().nullish(),message:z.string(),creation_dt:z.string().refine(value=>Number.isFinite(Date.parse(value)))
});

function teamupImages(markup:string):TeamupImage[] {
  const images=new Map<string,TeamupImage>();
  for (const [,attributes] of markup.matchAll(/<img\s+((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi)) {
    const fields=new Map<string,string>();
    for (const [,key,double,single,bare] of attributes.matchAll(/([^\s=/'"<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s<>"'\x60=]+)))?/g)) {
      if (!fields.has(key.toLowerCase())) fields.set(key.toLowerCase(),double ?? single ?? bare ?? '');
    }
    const src=fields.get('src')?.replace(/&(?:amp|#38|#x26);/gi,'&');
    if (!src) continue;
    try {
      const url=new URL(src);
      if (url.origin!=='https://files.teamup.com' || url.username || url.password) continue;
      images.set(url.href,{src:url.href,alt:plainHtml(fields.get('alt') ?? '').trim() || 'Teamup photo'});
    } catch {continue;}
  }
  return [...images.values()];
}

function teamupComments(value:unknown):TeamupComment[] | undefined {
  if (!Array.isArray(value)) return;
  const comments=new Map<string,TeamupComment>();
  for (const item of value) {
    const parsed=teamupComment.safeParse(item);
    if (!parsed.success) continue;
    const {id,name,message,creation_dt}=parsed.data;
    const body=plainHtml(message).trim();
    const images=teamupImages(message);
    if (body || images.length) comments.set(id,{id,actor:name?.trim() || 'Teamup user',body,created_at:creation_dt,images});
  }
  return [...comments.values()];
}
const isbFields=z.partialRecord(id,z.string().min(1).max(100));
function configuredIsb(event:TeamupEvent,connection:string) {
  const fields=isbFields.parse(JSON.parse(process.env.TEAMUP_ISB_FIELDS || '{}'));
  const field=fields[connection as typeof calendarIds[number]];
  if (!field || !event.custom || typeof event.custom!=='object' || !Object.hasOwn(event.custom,field)) return;
  const value=(event.custom as Record<string,unknown>)[field];
  if (value==null || value==='') return;
  // Text fields preserve leading zeros. An unrecognized value must not make a conflicting title authoritative.
  return typeof value==='string' && value.length<=64 ? value.trim() || undefined : false;
}
function normalize(event:TeamupEvent,connection?:string) {
  if (event.delete_dt) return {id:event.id,cancelled:true as const};
  const all_day=event.all_day===true;
  const details:CalendarDetails={
    title:event.title,start_dt:all_day?event.start_dt.slice(0,10):new Date(event.start_dt).toISOString(),
    end_dt:all_day?event.end_dt.slice(0,10):new Date(event.end_dt).toISOString(),all_day,
    location:event.location ?? '',who:event.who ?? '',notes:plainNotes(event),
    subcalendar_ids:[...event.subcalendar_ids].sort((a,b)=>a-b),
    directory_isb:connection?configuredIsb(event,connection):undefined
  };
  return {id:event.id,version:event.version,remote_id:event.remote_id,details,recurring:recurring(event),cancelled:false as const};
}
function inScope(connection:CalendarConnection,event:TeamupEvent) {
  return event.subcalendar_ids.some(value=>connection.subcalendars.includes(value));
}
async function fetchEvent(connection:CalendarConnection,id:string) {
  const result=await transport(connection,{operation:'get',id});
  if (result.status===404) return null;
  ensureSuccess(result,'get');
  const event=teamupEvent.parse(result.body?.event);
  if (event.id!==id) throw new SyncIssue('Teamup returned a different event ID.');
  return event.delete_dt?null:event;
}
async function verifiedRemoval(connection:CalendarConnection,id:string) {
  const changed_since=Math.floor(Date.now()/1000)-86400*29;
  const result=await transport(connection,{operation:'changes',changed_since});
  ensureSuccess(result,'changes');
  const entries=z.array(z.object({id:z.union([z.string(),z.number()]).transform(String),delete_dt:z.unknown()})).parse(result.body?.events);
  return entries.some(item=>item.id===id && typeof item.delete_dt==='string' && item.delete_dt.length>0);
}
function payloadFor(details:CalendarDetails,marker?:string) {
  return {...details,
    start_dt:details.all_day?details.start_dt+'T00:00:00+08:00':details.start_dt,
    end_dt:details.all_day?details.end_dt+'T23:59:59+08:00':details.end_dt,
    notes:html(details.notes).replace(/\r?\n/g,'<br>'),remote_id:marker};
}
async function checkpoint(job:Job,progress:Partial<Job['payload']>) {
  const saved=await rpc<boolean>('checkpoint_calendar_write',{job_id:job.id,token:job.lease_token,progress});
  if (saved) Object.assign(job.payload,progress);
  return saved;
}
const markerFor=(job:Job)=>'s4u-event-'+job.event!.id+'-'+job.id;
function sameField(key:keyof CalendarDetails,a:CalendarDetails,b:CalendarDetails) {
  const x=a[key],y=b[key];
  if (key==='subcalendar_ids') return a.subcalendar_ids.length===b.subcalendar_ids.length &&
    a.subcalendar_ids.every(value=>b.subcalendar_ids.includes(value));
  if ((key==='start_dt' || key==='end_dt') && !a.all_day && !b.all_day) return Date.parse(String(x))===Date.parse(String(y));
  return x===y;
}
async function findOrCreate(job:Job,connection:CalendarConnection,desired:CalendarDetails,preservedNotes?:string) {
  const marker=markerFor(job);
  const first=new Date(dateOf(desired.start_dt)+'T00:00:00Z');
  first.setUTCDate(first.getUTCDate()-1);
  const last=new Date(dateOf(desired.end_dt)+'T00:00:00Z');
  last.setUTCDate(last.getUTCDate()+1);
  const lookup=await transport(connection,{operation:'lookup',start_day:first.toISOString().slice(0,10),end_day:last.toISOString().slice(0,10),remote_id:marker});
  ensureSuccess(lookup,'lookup');
  const matches=z.array(teamupEvent).parse(lookup.body?.events).filter(item=>item.remote_id===marker && !item.delete_dt);
  if (matches.length>1) throw new SyncIssue('Multiple Teamup events match this request. Review the destination before retrying.');
  if (matches.length===1) return matches[0];
  if (job.payload.create_attempted) throw new SyncIssue('Create outcome is uncertain. Retry only searches for the original event.');
  if (!await checkpoint(job,{create_attempted:true})) throw new Error('Calendar job lease expired.');
  const result=await transport(connection,{operation:'create',event:{
    ...editableExtras(),...payloadFor(desired,marker),...(preservedNotes===undefined?{}:{notes:preservedNotes})
  }});
  ensureSuccess(result,'create');
  const event=teamupEvent.parse(result.body?.event);
  if (event.remote_id!==marker) throw new SyncIssue('Teamup returned an unexpected create reference. Verify the event before retrying.');
  return event;
}
function remoteConflict(message:string,current:TeamupEvent|null,connection?:string) {
  return new SyncIssue(message,current?normalize(current,connection):{cancelled:true});
}
async function write(job:Job) {
  const event=job.event!;
  const source=job.connection;
  const destination=job.destination!;
  if (!writesEnabled() || !source.enabled || !destination.enabled || !source.writes_enabled || !destination.writes_enabled) {
    throw new SyncIssue('Teamup writes are disabled for this connection.');
  }
  const operation=job.payload.operation;
  if (operation!=='cancel' && !event.details.subcalendar_ids.every(value=>destination.subcalendars.includes(value))) {
    throw new SyncIssue('A destination sub-calendar is no longer configured for this connection.');
  }
  if (operation==='create') return {event:normalize(await findOrCreate(job,destination,detailsSchema.parse(event.details)),destination.id)};
  if (!event.teamup_id || event.recurring) throw new SyncIssue('Edit recurring events in Teamup.');
  const current=await fetchEvent(source,event.teamup_id);
  const moveInFlight=operation==='move' && (job.payload.create_attempted || job.payload.copied_id);
  if (operation==='cancel' && !current && job.payload.remove_attempted) {
    if (await verifiedRemoval(source,event.teamup_id)) return {};
    throw new SyncIssue('The cancellation could not be verified. Check the event in Teamup before retrying.');
  }
  if (!current && !(operation==='move' && job.payload.remove_attempted)) {
    if (moveInFlight) throw new SyncIssue('The source is unavailable and a destination copy may exist. Review both calendars.',{partial:true});
    throw remoteConflict('Teamup removed this event or its calendar access changed.',null);
  }
  if (current && (recurring(current) || current.readonly || !current.subcalendar_ids.every(sub=>source.subcalendars.includes(sub)))) {
    if (moveInFlight) throw new SyncIssue('The source changed access or recurrence during the move. Review both calendars.',{...normalize(current),partial:true});
    throw remoteConflict('The source event became recurring, read-only, or moved outside the allowed sub-calendars.',current,source.id);
  }
  if (operation==='update' && Array.isArray(current?.attachments) && current.attachments.length) {
    throw new SyncIssue('Edit this event in Teamup to preserve its Teamup attachments.');
  }

  if (operation==='move') {
    if (current && current.version!==event.version && !moveInFlight) throw remoteConflict('Teamup changed the source event. Review it before moving.',current,source.id);
    if (current && !moveInFlight && (current.signup_enabled || current.comments_enabled ||
      (Array.isArray(current.attachments) && current.attachments.length) || (current.custom && Object.keys(current.custom).length))) {
      throw new SyncIssue('Move this event in Teamup to handle attachments, custom fields, comments, or signups.');
    }
    const desired=detailsSchema.parse(event.details);
    const preservedNotes=current && event.baseline?.notes===desired.notes?notesHtml(current):undefined;
    let copied=job.payload.copied_id?await fetchEvent(destination,job.payload.copied_id):await findOrCreate(job,destination,desired,preservedNotes);
    const partial={partial:true,details:copied?normalize(copied).details:undefined};
    if (!copied || copied.remote_id!==markerFor(job) || (job.payload.copied_version && copied.version!==job.payload.copied_version)) {
      throw new SyncIssue('The destination copy changed or cannot be verified. The source was kept.',partial);
    }
    if (!job.payload.copied_id) {
      if (!await checkpoint(job,{copied_id:copied.id,copied_version:copied.version})) throw new Error('Calendar job lease expired.');
      const verified=await fetchEvent(destination,copied.id);
      if (!verified || verified.version!==copied.version || verified.remote_id!==markerFor(job)) {
        throw new SyncIssue('The destination copy could not be verified. The source was kept.',partial);
      }
      copied=verified;
    }
    const copiedDetails=normalize(copied).details;
    if (!copiedDetails || (Object.keys(desired) as (keyof CalendarDetails)[]).some(key=>!sameField(key,desired,copiedDetails))) {
      throw new SyncIssue('The verified destination does not match the requested move. The source was kept.',partial);
    }
    if (current && current.version!==event.version) throw new SyncIssue('Destination copy exists. Teamup changed the source, so it was kept.',{...normalize(current),partial:true});
    if (current) {
      try {await remove(job,source,current);} catch {throw new SyncIssue('Destination copy exists. Removing the source could not be confirmed.',partial);}
    } else if (!await verifiedRemoval(source,event.teamup_id).catch(()=>false)) {
      throw new SyncIssue('Destination copy exists. Confirm the source removal in Teamup before retrying.',partial);
    }
    return {event:normalize(copied,destination.id)};
  }

  const latest=current!;
  const desired=event.details;
  const baseline=event.baseline ?? desired;
  const next=normalize(latest).details!;
  const keys=Object.keys(desired) as (keyof CalendarDetails)[];
  const changed=keys.filter(key=>!sameField(key,desired,baseline));
  if (latest.version!==event.version) {
    if (operation==='update' && job.payload.create_attempted && changed.every(key=>sameField(key,desired,next))) return {event:normalize(latest,source.id)};
    throw remoteConflict('Teamup changed this event. Compare both versions before reapplying your edits.',latest,source.id);
  }
  if (operation==='cancel') {
    await remove(job,source,latest);
    return {};
  }
  detailsSchema.parse(desired);
  if (!changed.length) return {event:normalize(latest,source.id)};
  if (changed.includes('notes') && linkedDescription(latest)) throw new SyncIssue('Edit the description in Teamup to preserve its links and media.');
  const crm=payloadFor(desired);
  const merged={...editableExtras(latest),...payloadFor(next,latest.remote_id ?? undefined),notes:notesHtml(latest),
    start_dt:latest.start_dt,end_dt:latest.end_dt,id:latest.id,version:latest.version,
    ...Object.fromEntries(changed.map(key=>[key,crm[key]]))};
  if (!await checkpoint(job,{create_attempted:true})) throw new Error('Calendar job lease expired.');
  const result=await transport(source,{operation:'update',id:latest.id,event:merged});
  if ([409,412].includes(result.status) || result.body?.error?.id==='event_validation_conflict') {
    throw remoteConflict('Teamup reported a concurrent event change.',await fetchEvent(source,latest.id),source.id);
  }
  ensureSuccess(result,'update');
  const updated=teamupEvent.parse(result.body?.event);
  if (updated.id!==latest.id || updated.delete_dt) throw new SyncIssue('Teamup did not confirm the requested update.');
  return {event:normalize(updated,source.id)};
}
async function remove(job:Job,source:CalendarConnection,event:TeamupEvent) {
  if (!await checkpoint(job,{remove_attempted:true})) throw new Error('Calendar job lease expired.');
  const result=await transport(source,{operation:'delete',id:event.id,event:{version:event.version}});
  if ([409,412].includes(result.status) || result.body?.error?.id==='event_validation_conflict') {
    throw remoteConflict('Teamup reported a concurrent event change before cancellation.',await fetchEvent(source,event.id),source.id);
  }
  ensureSuccess(result,'delete');
}
async function inbound(job:Job) {
  const connection=job.connection;
  if (job.kind==='calendar-read') {
    const id=remoteId.parse(job.payload.remote_id);
    const event=await fetchEvent(connection,id);
    if (!event && job.payload.removed) return {removed:id};
    return {events:event && inScope(connection,event)?[normalize(event,connection.id)]:[]};
  }
  const operation=job.payload.changed_since?'changes':'list';
  const result=await transport(connection,{operation,start_day:job.payload.first_day,end_day:job.payload.last_day,changed_since:job.payload.changed_since});
  ensureSuccess(result,operation);
  const list=z.array(z.unknown()).parse(result.body?.events);
  const check_deletions=list.flatMap(value=>{
    const tombstone=z.object({id:remoteId,delete_dt:z.string().min(1)}).safeParse(value);
    return tombstone.success?[tombstone.data.id]:[];
  });
  const events=list.filter(value=>!(value as {delete_dt?:unknown})?.delete_dt).map(value=>teamupEvent.parse(value));
  const today=new Date(manilaDay()+'T00:00:00Z');
  const lower=new Date(today),upper=new Date(today);
  lower.setUTCDate(lower.getUTCDate()-(connection.past_days ?? 30));
  upper.setUTCDate(upper.getUTCDate()+(connection.future_days ?? 90));
  const first=lower.toISOString().slice(0,10),last=upper.toISOString().slice(0,10);
  return {events:events.filter(event=>inScope(connection,event)).map(event=>{
    const normalized=normalize(event,connection.id);
    const details=normalized.details;
    return {...normalized,known_only:operation==='changes' && !!details &&
      (dateOf(details.start_dt)>last || dateOf(details.end_dt)<first)};
  }),check_deletions};
}

export async function processMirrorJobs(limit=4,schedule=true) {
  const configurationError=workerConfigurationError();
  if (configurationError) throw new HttpError(503,configurationError);
  if (schedule) await rpc('queue_calendar_scans',{connection:null});
  let processed=0;
  for (;processed<limit;processed++) {
    const job=await rpc<Job|null>('claim_calendar_work');
    if (!job) break;
    let outcome;
    try {outcome=await (job.kind==='calendar-write'?write(job):inbound(job));}
    catch (error) {
      const moveMayHaveCopied=job.payload.operation==='move' && (job.payload.copied_id || job.payload.create_attempted)
        && !(error instanceof SyncIssue && error.clearCreate);
      outcome={error:error instanceof SyncIssue?error.message:error instanceof z.ZodError?'Teamup returned unexpected event data.':
        moveMayHaveCopied?'A destination copy may exist. Review both calendars before retrying.':
          error instanceof Error && /^Teamup [a-z]+ returned HTTP [0-9]+[.]$/.test(error.message)?error.message:'Teamup request could not be confirmed.',
        terminal:error instanceof SyncIssue,conflict:(error instanceof SyncIssue?error.conflict:undefined)
          ?? (moveMayHaveCopied?{partial:true}:undefined),
        clear_create:error instanceof SyncIssue?error.clearCreate:false};
    }
    const completion={job_id:job.id,token:job.lease_token};
    let finished;
    try {finished=await rpc<boolean>('finish_calendar_work',{...completion,outcome});}
    catch (error) {
      if (job.kind==='calendar-write' || 'error' in outcome) throw error;
      // A failed merge rolls back completion. Record a failed attempt without reapplying the event batch.
      const code=(error as {code?:string}).code;
      console.error('Calendar import could not save its batch',job.id,code && /^[0-9A-Z]{5,8}$/.test(code)?code:'');
      finished=await rpc<boolean>('finish_calendar_work',{...completion,outcome:{error:'The calendar worker could not save the Teamup events.'}});
    }
    if (!finished) throw new HttpError(503,'The calendar worker lost its job lease. The queue will retry.');
  }
  return processed;
}

export async function mirrorWebhook(raw:Buffer,signature:string,payload:unknown) {
  const header=z.object({calendar:z.string().min(1).max(100)}).safeParse(payload);
  if (!header.success) return false;
  const provider=header.data.calendar;
  let connection:{id:string;enabled:boolean}|null;
  if (demo()) [connection]=await demoQuery('select id,enabled from public.calendar_connections where provider_id=$1',[provider]) as {id:string;enabled:boolean}[];
  else {
    const {data,error}=await liveAdmin().from('calendar_connections').select('id,enabled').eq('provider_id',provider).maybeSingle();
    if (error) throw error;
    connection=data;
  }
  if (!connection) return false;
  const credential=secrets(connection.id);
  if (!connection.enabled || !credential?.webhookSecret || !safeEqual(signature,createHmac('sha256',credential.webhookSecret).update(raw).digest('hex'))) {
    throw new HttpError(401,'Invalid Teamup connection or signature.');
  }
  const delivery=z.object({id:z.string().min(1).max(100),dispatch:z.array(z.object({trigger:z.string(),event:z.unknown()})).max(200)}).parse(payload);
  const items=new Map<string,boolean>();
  for (const item of delivery.dispatch) {
    if (!['event.created','event.modified','event.removed'].includes(item.trigger)) continue;
    const {id}=z.object({id:remoteId}).parse(item.event);
    items.set(id,item.trigger==='event.removed' || items.get(id)===true);
  }
  await rpc('queue_calendar_webhook',{connection:connection.id,delivery:delivery.id,items:[...items].map(([remote_id,removed])=>({remote_id,removed}))});
  return true;
}

export async function mirrorRequest(method:string,segment:string|undefined,url:string,requestBody:()=>Promise<unknown>,session:EmployeeSession) {
  if (method==='GET' && segment==='search') {
    const params=new URL(url).searchParams;
    const query=z.string().trim().min(2).max(120).parse(params.get('q')).toLowerCase();
    const client=z.uuid().nullish().parse(params.get('client'));
    const today=manilaDay();
    const midday=Date.parse(today+'T12:00:00+08:00');
    const from=manilaDay(new Date(midday-365*86400000));
    const to=manilaDay(new Date(midday+365*86400000));
    const snapshot=await rpc<CalendarSnapshot>('calendar_snapshot',{first_day:from,last_day:to,client_filter:null},session);
    const names=new Map(snapshot.connections.map(connection=>[connection.id,connection.name]));
    const isb=/^isb[\s_-]*(\d+)$/.exec(query)?.[1];
    const isbMatches=(value:string)=>[...value.matchAll(/(?:^|[^a-z0-9])isb[\s_-]*(\d+)(?![a-z0-9])/gi)].some(match=>match[1]===isb);
    const limit=25;
    const results:CalendarSearchResult[]=[];
    for (const event of [...snapshot.events].reverse()) {
      if (event.cancelled) continue;
      const {title,start_dt:start,directory_isb:configured}=event.details;
      const linked=client && event.client_id===client;
      const matches=isb?linked || isbMatches(title) || (typeof configured==='string' && isbMatches(configured))
        :linked || title.toLowerCase().includes(query) || (typeof configured==='string' && configured.toLowerCase().includes(query));
      if (matches) results.push({id:event.id,calendar_id:event.calendar_id,calendar_name:names.get(event.calendar_id) ?? '',title,start});
      if (results.length>limit) break;
    }
    return {results:results.slice(0,limit),more:results.length>limit};
  }
  if (method==='GET' && segment==='event') {
    const target=z.uuid().parse(new URL(url).searchParams.get('id'));
    const popup=await rpc<CalendarPopup|null>('calendar_event_popup',{target},session);
    if (!popup) throw new HttpError(404,'Calendar event is unavailable.');
    const canEditInCalendar=popup.connection.can_edit;
    popup.connection.can_edit &&= writesEnabled();
    if (popup.event.teamup_id && popup.connection.enabled && !popup.event.cancelled) {
      const remote=await fetchEvent(popup.connection,popup.event.teamup_id).catch(()=>null);
      if (remote && inScope(popup.connection,remote)) {
        const dateField=(value:unknown)=>typeof value==='string' && Number.isFinite(Date.parse(value))?value:undefined;
        const canReadMedia=popup.event.client_id!==undefined;
        const canReadComments=canReadMedia && remote.comments_enabled===true &&
          (remote.comments_visibility==='all_users' || (canEditInCalendar && remote.readonly!==true));
        popup.teamup={version:remote.version,readonly:remote.readonly===true,recurring:recurring(remote),
          created_at:dateField(remote.creation_dt),updated_at:dateField(remote.update_dt),
          comments_enabled:typeof remote.comments_enabled==='boolean'?remote.comments_enabled:undefined,
          attachment_count:Array.isArray(remote.attachments)?remote.attachments.length:undefined,description_has_links:linkedDescription(remote),
          images:canReadMedia?teamupImages(notesHtml(remote)):undefined,comments:canReadComments?teamupComments(remote.comments):undefined};
      }
    }
    return popup;
  }
  if (method==='GET' && segment==='subcalendars') {
    const connectionId=id.parse(new URL(url).searchParams.get('connection'));
    const today=manilaDay();
    const snapshot=await rpc<CalendarSnapshot>('calendar_snapshot',
      {first_day:today,last_day:today,client_filter:null},session);
    const connection=snapshot.connections.find(item=>item.id===connectionId && item.enabled);
    if (!connection) throw new HttpError(404,'Calendar is unavailable.');
    const result=await transport(connection,{operation:'subcalendars'});
    ensureSuccess(result,'subcalendars');
    const subcalendars=z.array(z.object({id:z.number().int(),name:z.string().default(''),
      color:z.unknown().optional().transform(teamupColor),
      readonly:z.unknown().optional().transform(value=>value===true)})).parse(result.body?.subcalendars);
    return {subcalendars:subcalendars.filter(item=>connection.subcalendars.includes(item.id))};
  }
  if (method==='GET' && (!segment || segment==='sync')) {
    if (segment==='sync' && session.employee.role!=='Admin') throw new HttpError(403,'Administrator access required.');
    const query=new URL(url).searchParams;
    const today=manilaDay();
    const first=day.parse(query.get('from') ?? today),last=day.parse(query.get('to') ?? first);
    const difference=Date.parse(last)-Date.parse(first);
    if (difference<0 || difference>732*86400000) throw new HttpError(422,'Select a calendar range of up to two years.');
    const client=query.has('client')?z.uuid().parse(query.get('client')):null;
    if (demo()) await processMirrorJobs(40);
    const snapshot=await rpc<CalendarSnapshot>('calendar_snapshot',{first_day:first,last_day:last,client_filter:client},session);
    if (!writesEnabled()) snapshot.connections.forEach(connection=>{connection.can_edit=false;});
    if (segment==='sync') {
      snapshot.worker_configuration_error=workerConfigurationError();
      snapshot.sync_activity=await rpc<Record<string,CalendarSyncActivity>>('calendar_sync_activity',{},session);
    }
    return snapshot;
  }
  if (method!=='POST') throw new HttpError(404,'Calendar route unavailable.');
  if (segment==='comment') {
    requireCalendarWrites();
    const {id:target,content}=z.object({id:z.uuid(),content:z.string().trim().min(1).max(2000)}).parse(await requestBody());
    await rpc('add_calendar_event_comment',{target,content},session);
    return {id:target};
  }
  if (segment==='setup' || segment==='sync') {
    if (session.employee.role!=='Admin') throw new HttpError(403,'Administrator access required.');
    if (segment==='sync') {
      const {id:connection}=z.object({id}).parse(await requestBody());
      const configurationError=workerConfigurationError();
      if (configurationError) throw new HttpError(503,configurationError);
      const queued=await rpc('queue_calendar_scans',{connection},session);
      if (demo()) await processMirrorJobs(40,false);
      return {queued};
    }
    const config=configuration.parse(await requestBody());
    if (config.enabled) {
      if (!config.provider_id || !secrets(config.id)) throw new HttpError(422,'Set the Teamup calendar ID and server credentials before enabling the connection.');
      const result=await transport({...config,enabled:true} as CalendarConnection,{operation:'subcalendars'});
      if (result.status!==200) throw new HttpError(422,'Teamup could not verify the calendar link credential.');
      const available=z.array(z.object({id:z.number().int()})).parse(result.body?.subcalendars);
      if (!config.subcalendars.length || !config.subcalendars.every(sub=>available.some(item=>item.id===sub))) {
        throw new HttpError(422,'The Teamup link does not grant access to every configured sub-calendar.');
      }
    }
    await rpc('calendar_setup',{connection:config.id,settings:config},session);
    return {id:config.id};
  }
  if (segment==='event') {
    const parsed=eventInput.parse(await requestBody());
    const {op,...input}=parsed;
    if (op!=='accept_remote') requireCalendarWrites();
    const id=parsed.op==='save' && !parsed.id && parsed.request_id
      ?await rpc('create_calendar_event_once',{request:parsed.request_id,input,allow_writes:writesEnabled()},session)
      :await rpc('calendar_action',{op,input,allow_writes:writesEnabled()},session);
    if (demo()) await processMirrorJobs(1,false);
    return {id};
  }
  throw new HttpError(404,'Calendar route unavailable.');
}
