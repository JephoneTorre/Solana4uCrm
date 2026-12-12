import {z} from 'zod';
import {draftFields,emptyDraft,localVisit,type ClientFile,type Visit} from './model';
import {draftSchema} from './validation';
import {demo,demoQuery,env,HttpError,mirroredProvider,rpc} from './server';
import {directTeamup,requestTeamup} from './teamup-api';

export async function automation(name:string,input:unknown) {
  const result = await fetch(env('N8N_INTERNAL_URL').replace(/\/$/,'')+'/webhook/'+name,{
    method:'POST',headers:{'Content-Type':'application/json','X-CRM-Integration':env('N8N_CRM_TOKEN')},
    body:JSON.stringify(input),signal:AbortSignal.timeout(18000),cache:'no-store'
  });
  if (!result.ok) throw new Error('Automation returned HTTP '+result.status);
  return result.json();
}
export async function extractDraft(text:string) {
  if (!demo()) {
    try {return draftSchema.parse(await automation('crm-extract',{text,model:env('OPENAI_MODEL')}));}
    catch {throw new HttpError(503,'Extraction is unavailable. You can enter the inquiry manually.');}
  }
  const prefixes = {name:'name',contact:'contact',address:'address',interest:'interest',notes:'notes',proposed_visit:'visit'};
  const draft = {...emptyDraft,uncertain:[] as string[]};
  for (const key of Object.keys(draftFields) as (keyof typeof draftFields)[]) {
    draft[key] = text.match(new RegExp('^'+prefixes[key]+': *([^\r\n]+)','im'))?.[1].trim().slice(0,
      {name:200,contact:200,address:500,interest:500,notes:4000,proposed_visit:200}[key]) ?? '';
    if (!draft[key] || key==='proposed_visit') draft.uncertain.push(key);
  }
  return draft;
}

const teamupTimedDate=z.iso.datetime({offset:true});
const teamupAllDayDate=z.union([teamupTimedDate,z.iso.datetime({local:true}),z.iso.date()]);
export const teamupEvent = z.object({
  id:z.union([z.string().min(1),z.number()]).transform(String),
  version:z.union([z.string().min(1),z.number().transform(String)]),
  remote_id:z.string().nullable().optional(),start_dt:z.string(),end_dt:z.string(),
  title:z.string().nullish().transform(value=>value ?? ''),location:z.string().nullish(),who:z.string().nullish(),
  notes:z.union([z.string(),z.object({html:z.string()})]).nullish(),
  subcalendar_ids:z.array(z.number().int().positive()).min(1),all_day:z.boolean().optional(),delete_dt:z.string().nullish()
}).passthrough().superRefine((event,context)=>{
  const date=event.all_day?teamupAllDayDate:teamupTimedDate;
  for (const field of ['start_dt','end_dt'] as const) {
    if (!date.safeParse(event[field]).success) context.addIssue({code:'custom',path:[field],message:'Invalid Teamup event date'});
  }
});
type TeamupEvent = z.infer<typeof teamupEvent>;
type Operation = 'lookup'|'get'|'create'|'update'|'delete';
type Job = {id:string;lease_token:string;kind:'teamup'|'inbound';visit:Visit;
  isb:string;engineer_name:string;allowed_calendars:number[];engineers:{id:string;name:string}[];
  payload:{create_attempted?:boolean;calendar_id?:string;fields?:string[];removed?:boolean;manual?:boolean};file?:ClientFile};
export const teamupCalendarId = () => demo() ? 'demo-teamup' : env('TEAMUP_CALENDAR_ID');
const eventId = (job:Job) => job.visit.teamup_id;
const remoteId = (job:Job) => 'solana4u-'+job.visit.id;
export const html = (value:string) => value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
export const notesHtml = (event:TeamupEvent) => typeof event.notes==='string'?event.notes:event.notes?.html ?? '';
export const plainHtml = (value:string) => value.replace(/<br\s*\/?>|<\/p>/gi,'\n').replace(/<[^>]*>/g,'')
  .replace(/&(amp|lt|gt|quot|#39);/g,(_,code:string)=>({amp:'&',lt:'<',gt:'>',quot:'"','#39':"'"})[code] ?? '');
export const plainNotes = (event:TeamupEvent) => plainHtml(notesHtml(event));
function managed(job:Job) {
  const visit = job.visit;
  return {
    title:job.isb+' | '+visit.kind,
    start_dt:localVisit(visit.starts_at)+':'+new Date(visit.starts_at).toISOString().slice(17,19)+'+08:00',
    end_dt:localVisit(visit.ends_at)+':'+new Date(visit.ends_at).toISOString().slice(17,19)+'+08:00',
    location:visit.address,who:job.engineer_name,notes:html(visit.notes).replace(/\r?\n/g,'<br>'),
    subcalendar_ids:visit.calendar_ids,all_day:false,remote_id:remoteId(job)
  };
}
export function editableExtras(event?:TeamupEvent) {
  return {
    signup_enabled:event?.signup_enabled ?? false,
    signup_deadline_enabled:event?.signup_deadline_enabled,
    signup_deadline:event?.signup_deadline,
    signup_visibility:event?.signup_visibility,
    signup_limit:event?.signup_limit,
    comments_enabled:event?.comments_enabled ?? false,
    comments_visibility:event?.comments_visibility,
    custom:event?.custom,
    tz:event?.tz
  };
}
function equalManaged(event:TeamupEvent,desired:ReturnType<typeof managed>) {
  return event.title===desired.title && Date.parse(event.start_dt)===Date.parse(desired.start_dt) &&
    Date.parse(event.end_dt)===Date.parse(desired.end_dt) && (event.location ?? '')===desired.location &&
    (event.who ?? '')===desired.who && notesHtml(event)===desired.notes && !event.all_day &&
    [...event.subcalendar_ids].sort().join() === [...desired.subcalendar_ids].sort().join();
}
async function mockTeamup(operation:Operation,job:Job,event:Record<string,unknown>) {
  const returning = " returning event||jsonb_build_object('id',id,'version',version::text) as event";
  type Row = {event:unknown};
  let rows:Row[];
  switch (operation) {
    case 'lookup': case 'get':
      rows=await demoQuery<Row>("select event||jsonb_build_object('id',id,'version',version::text) as event from demo_teamup where "+
        (operation==='lookup'?'remote_id':'id')+'=$1',[operation==='lookup'?remoteId(job):eventId(job)]);
      return {status:rows.length?200:404,matched:rows.length>0,body:{event:rows[0]?.event}};
    case 'create':
      rows=await demoQuery<Row>('insert into demo_teamup(remote_id,event) values($1,$2)'+returning,[remoteId(job),event]);
      return {status:201,body:{event:rows[0].event}};
    case 'update':
      rows=await demoQuery<Row>('update demo_teamup set event=event||$1::jsonb,version=version+1 where id=$2 and version=$3'+returning,[event,eventId(job),event.version]);
      return {status:rows.length?200:409,body:{event:rows[0]?.event}};
    case 'delete':
      rows=await demoQuery<Row>('delete from demo_teamup where id=$1 and version=$2'+returning,[eventId(job),event.version]);
      return {status:rows.length?204:409,body:{}};
  }
}
class Conflict extends Error {}
class CreateRejected extends Error {}
class ReviewRequired extends Error {}
async function teamup(operation:Operation,job:Job,event:Record<string,unknown> = {}) {
  const input={operation,id:eventId(job),remote_id:remoteId(job),
      start_day:localVisit(new Date(Date.parse(job.visit.starts_at)-86400000).toISOString()).slice(0,10),
      end_day:localVisit(new Date(Math.max(Date.parse(job.visit.starts_at),Date.parse(job.visit.ends_at))+86400000).toISOString()).slice(0,10),event};
  let result;
  if (demo()) result=await mockTeamup(operation,job,event);
  else {
    const calendar=env('TEAMUP_CALENDAR_KEY');
    result=directTeamup()?await requestTeamup(calendar,env('TEAMUP_API_KEY'),input):
      await automation(operation==='create'?'crm-teamup-create':'crm-teamup',{...input,calendar});
    if (directTeamup() && operation==='lookup' && result.status===200 && Array.isArray(result.body?.events)) {
      const matches=result.body.events.filter((candidate:{remote_id?:string;delete_dt?:string})=>
        candidate?.remote_id===input.remote_id && !candidate.delete_dt);
      result={status:matches.length===1?200:matches.length===0?404:409,matched:matches.length===1,body:{event:matches[0]}};
    }
  }
  if (operation==='lookup' && result.status===404 && result.matched===false) return null;
  if (operation==='lookup' && result.status===409) throw new ReviewRequired('Multiple Teamup events match this visit. Review them in Teamup before retrying.');
  if (operation==='get' && result.status===404) return null;
  if ([409,412].includes(result.status) || result.body?.error?.id==='event_validation_conflict') {
    throw new Conflict('Conflict: Teamup changed this event. Load the current Teamup version before editing.');
  }
  if (operation==='create' && [400,401,403,404,422].includes(result.status)) {
    throw new CreateRejected('Teamup rejected this create with HTTP '+result.status+'. Correct the configuration or access and retry.');
  }
  if (result.status<200 || result.status>=300 || !Number.isInteger(result.status)) throw new Error('Teamup '+operation+' returned HTTP '+result.status+'.');
  if (operation==='delete') return null;
  const parsed = teamupEvent.parse(result.body?.event);
  if (['get','update'].includes(operation) && parsed.id!==eventId(job)) throw new ReviewRequired('Teamup returned a different event ID.');
  if (operation==='lookup' && parsed.remote_id!==remoteId(job)) throw new ReviewRequired('Teamup lookup returned an unexpected remote ID.');
  return parsed.delete_dt ? null : parsed;
}
const link = (event:TeamupEvent) => ({calendar_id:teamupCalendarId(),event_id:event.id,version:event.version,title:event.title,engineer_name:event.who});
function checkCalendar(job:Job) {
  const calendar = teamupCalendarId();
  if ((eventId(job) && job.visit.teamup_calendar_id!==calendar)
    || (job.payload.calendar_id && job.payload.calendar_id!==calendar)) {
    throw new ReviewRequired('This visit belongs to a different or unverified Teamup calendar. Ask an administrator to check its calendar link.');
  }
}
function checkDestination(job:Job,ids:number[]) {
  if (!ids.every(id=>job.allowed_calendars?.includes(id))) {
    throw new ReviewRequired('The Teamup event is outside the configured visit sub-calendars.');
  }
}
function updatePayload(job:Job,current:TeamupEvent,desired:ReturnType<typeof managed>) {
  const edited = Object.fromEntries(Object.entries(desired).filter(([field])=>job.payload.fields?.includes(field)));
  return {
    ...editableExtras(current),
    id:current.id,version:current.version,start_dt:current.start_dt,end_dt:current.end_dt,subcalendar_ids:current.subcalendar_ids,
    all_day:current.all_day ?? false,title:current.title,location:current.location ?? '',who:current.who ?? '',
    notes:notesHtml(current),remote_id:current.remote_id,...edited
  };
}
async function applyOutbound(job:Job) {
  if (await mirroredProvider(teamupCalendarId())) {
    throw new ReviewRequired('This master calendar is managed by the calendar mirror. Review the visit in Calendars.');
  }
  checkCalendar(job);
  checkDestination(job,job.visit.calendar_ids);
  const desired = managed(job);
  if (!eventId(job)) {
    if (job.visit.status==='Cancelled') return {};
    const existing = await teamup('lookup',job);
    if (existing) {
      checkDestination(job,existing.subcalendar_ids);
      const reconciled = remoteDetails(job,existing);
      return {...link(existing),reconciled};
    }
    if (job.payload.create_attempted || !await rpc('mark_create',{job_id:job.id,token:job.lease_token,calendar_id:teamupCalendarId()})) {
      throw new Error('Create outcome is uncertain. Verify the visit in Teamup. Retry searches for the existing event.');
    }
    const created = await teamup('create',job,{...desired,...editableExtras()});
    if (!created) throw new Error('Missing Teamup create response.');
    if (created.remote_id!==desired.remote_id) throw new ReviewRequired('Teamup create returned an unexpected remote ID. Verify this visit in Teamup before retrying.');
    checkDestination(job,created.subcalendar_ids);
    return link(created);
  }
  const current = await teamup('get',job);
  if (!current) throw new Conflict('Conflict: The event is missing from Teamup. Load its current Teamup status.');
  checkDestination(job,current.subcalendar_ids);
  if (current.version!==job.visit.teamup_version) throw new Conflict('Conflict: Teamup has a newer version. Load the current Teamup version before editing.');
  if (current.rrule || current.ristart_dt || current.all_day) throw new Conflict('Conflict: Restore this visit to a single timed event in Teamup, then load it again.');
  if (job.visit.status==='Cancelled') {
    await teamup('delete',job,{version:current.version});
    return {};
  }
  if (equalManaged(current,desired) || job.payload.fields?.length===0) return link(current);
  // Older queued jobs predate the field list and contain a full CRM edit.
  const payload = updatePayload({...job,payload:{...job.payload,fields:job.payload.fields ?? Object.keys(desired).filter(field=>field!=='remote_id')}},current,desired);
  const updated = await teamup('update',job,payload);
  if (!updated) throw new Error('Missing Teamup update response.');
  return link(updated);
}
function remoteDetails(job:Job,current:TeamupEvent) {
  checkDestination(job,current.subcalendar_ids);
  if (current.all_day || current.rrule || current.ristart_dt || Date.parse(current.end_dt)<=Date.parse(current.start_dt) || !current.location?.trim()) {
    throw new ReviewRequired('Teamup visits require a single timed event with a site address. Correct it in Teamup and reload.');
  }
  const engineers = job.engineers.filter(employee=>employee.name.trim().toLowerCase()===current.who?.trim().toLowerCase());
  if (engineers.length!==1) throw new ReviewRequired('Teamup Who must match one active CRM engineer. Correct the name in Teamup and reload.');
  return {starts_at:current.start_dt,ends_at:current.end_dt,address:current.location,calendar_ids:current.subcalendar_ids,
    title:current.title,notes:plainNotes(current),engineer:engineers[0].id,engineer_name:current.who};
}
async function applyInbound(job:Job) {
  if (!eventId(job)) return {};
  checkCalendar(job);
  const current = await teamup('get',job);
  if (!current) {
    if (job.payload.removed) return {remote_version:job.visit.teamup_version,cancelled:true};
    if (job.visit.status==='Cancelled' && job.visit.sync_status==='Synced') return {};
    throw new ReviewRequired('Teamup event is unavailable. Check its calendar access or confirm a removal in Teamup.');
  }
  if (job.visit.sync_error?.startsWith('Conflict:') && !job.payload.manual) return {};
  if (current.version===job.visit.teamup_version && job.visit.sync_status==='Synced' && job.visit.status==='Scheduled') return {};
  return {remote_version:current.version,cancelled:false,...remoteDetails(job,current)};
}
export async function processCalendarJobs() {
  let processed = 0;
  for (const job_kind of ['teamup','inbound']) {
    for (let count=0;count<3;count++) {
      const job = await rpc<Job|null>('claim_job',{job_kind});
      if (!job) break;
      let outcome:Record<string,unknown>;
      try {outcome = await (job.kind==='teamup' ? applyOutbound(job) : applyInbound(job));}
      catch(error) {
        outcome = {error:error instanceof z.ZodError?'Unexpected event fields returned by Teamup.':
          error instanceof Error?error.message.slice(0,400):'Calendar operation failed.',
          terminal:error instanceof Conflict || error instanceof CreateRejected || error instanceof ReviewRequired,clear_create:error instanceof CreateRejected};
      }
      if (job.kind==='inbound') outcome.revision=job.visit.revision;
      await rpc('finish_job',{job_id:job.id,token:job.lease_token,kind_filter:job.kind,outcome});
      processed++;
    }
  }
  return processed;
}
