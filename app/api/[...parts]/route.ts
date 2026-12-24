import {createHmac} from 'node:crypto';
import {cookies} from 'next/headers';
import {z, ZodError} from 'zod';
import {
  HttpError,approveEmployee,demo,demoQuery,downloadFile,employeeSession,env,liveAdmin,liveSession,mirroredProvider,rpc,
  safeEqual,setDemoSession,storedSize,writeDemoFile,type EmployeeSession
} from '../../../lib/server';
import {approvalSchema,extractionSchema,netMeteringSchema,passwordSignInSchema,projectWorkflowSchema,startImportedProjectSchema,writeSchema} from '../../../lib/validation';
import {extractDraft,processCalendarJobs,teamupCalendarId} from '../../../lib/integrations';
import {mirrorRequest,mirrorWebhook,processMirrorJobs,requireCalendarWrites,uploadCalendarDescriptionImage} from '../../../lib/calendar-mirror';
import {directTeamup} from '../../../lib/teamup-api';
import {demoPassword,type Activity,type ClientFile,type Employee,type Snapshot} from '../../../lib/model';
import {clientDriveConfigured,downloadAssessmentPhoto,processCompanyDrive,verifyAssessmentDrive} from '../../../lib/field-assessments';
import {browserCallWebhook,browserVoiceEnabled,startBrowserCall} from '../../../lib/browser-voice';
import {metaAttachmentRequest,metaConversationRequest,metaWebhook} from '../../../lib/meta-conversations';
import {collectAnalyticsHistory,type AnalyticsHistory} from '../../../lib/analytics';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const uuid = z.uuid();
const json = (data:unknown,status=200) => Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const fileBody = (blob:Blob,name:string) => new Response(blob,{
  headers:{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(name).replace(/['()]/g,c=>'%'+c.charCodeAt(0).toString(16)),
    'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store'}
});

async function body(req:Request,max=75000) {
  if (Number(req.headers.get('content-length'))>max) throw new HttpError(413,'Request is too large.');
  const text = await req.text();
  if (Buffer.byteLength(text)>max) throw new HttpError(413,'Request is too large.');
  try {return JSON.parse(text);} catch {throw new HttpError(400,'Expected a JSON request.');}
}
function requireToken(req:Request,key:string) {
  const expected = demo() && key==='ARCHIVE_TOKEN' ? process.env.ARCHIVE_TOKEN || 'local-demo-archive' : env(key);
  if (!safeEqual(req.headers.get('authorization') ?? '', 'Bearer '+expected)) throw new HttpError(401,'Invalid integration credentials.');
}
function checkOrigin(req:Request) {
  const origin = req.headers.get('origin');
  if (!origin) return;
  const allowed = demo() ? 'http://'+req.headers.get('host') : env('PUBLIC_ORIGIN');
  if (origin !== allowed) throw new HttpError(403,'Invalid request origin.');
}
async function getFile(id:string,session:EmployeeSession) {
  const fileId = uuid.parse(id);
  if (demo()) return (await demoQuery<ClientFile>('select * from public.files where id=$1',[fileId],session.employee.id))[0];
  const result = await session.supabase!.from('files').select('*').eq('id',fileId).maybeSingle();
  if (result.error) throw result.error;
  return result.data as ClientFile|undefined;
}
async function analyticsHistory(session:EmployeeSession) {
  if (session.employee.role==='Engineer') throw new HttpError(403,'Analytics is available to office staff.');
  const history:AnalyticsHistory={stages:[],sent:[]};
  const fields='id,entity,entity_id,client_id,changes,created_at';
  const entities=['clients','proposals'];
  if (demo()) {
    const rows=await demoQuery<Activity>(`select ${fields} from public.activity where entity in ($1,$2) order by id`,entities,session.employee.id);
    collectAnalyticsHistory(rows,history);
    return history;
  }
  let after=0;
  for (;;) {
    const {data,error}=await session.supabase!.from('activity').select(fields).in('entity',entities).gt('id',after).order('id').limit(500);
    if (error) throw error;
    if (!data.length) return history;
    collectAnalyticsHistory(data,history);
    after=data[data.length-1].id;
  }
}
async function auth(req:Request,action:string) {
  if (action==='logout') {
    if (demo()) (await cookies()).delete('crm-demo');
    else await (await liveSession()).auth.signOut();
    return json({});
  }
  const input = passwordSignInSchema.parse(await body(req,4096));
  if (demo()) {
    const [employee] = await demoQuery<Employee>('select * from public.employees where email=$1 and active',[input.email]);
    if (!employee || !safeEqual(input.password,demoPassword)) throw new HttpError(401,'Email or password is incorrect, or the account is unavailable.');
    await setDemoSession(employee.id);
  } else {
    const session = await liveSession();
    const {error} = await session.auth.signInWithPassword(input);
    if (error?.status===429) throw new HttpError(429,'Too many sign-in attempts. Try again shortly.');
    if (error?.status && error.status>=500) throw new HttpError(503,'Sign-in is temporarily unavailable. Try again shortly.');
    if (error) throw new HttpError(401,'Email or password is incorrect, or the account is unavailable.');
    try {await employeeSession();} catch(error) {await session.auth.signOut({scope:'local'});throw error;}
  }
  return json({});
}
async function archive(req:Request, parts:string[]) {
  requireToken(req,'ARCHIVE_TOKEN');
  if (parts[1]==='claim' && req.method==='POST') return json(await rpc('claim_job',{job_kind:'archive'}));
  const job_id = uuid.parse(parts[2]);
  const token = uuid.parse(req.headers.get('x-archive-lease'));
  const key = await rpc<string|null>('archive_object',{job_id,token});
  if (!key) throw new HttpError(409,'The archive lease expired.');
  if (parts[1]==='file' && req.method==='GET') return fileBody(await downloadFile(key),'archive-download');
  if (parts[1]==='finish' && req.method==='POST') {
    const outcome = z.union([z.object({path:z.string().min(1).max(260)}),z.object({error:z.string().min(1).max(500)})]).parse(await body(req));
    if (!await rpc('finish_job',{job_id,token,kind_filter:'archive',outcome})) throw new HttpError(409,'The archive lease expired.');
    return json({});
  }
  throw new HttpError(404,'Route unavailable.');
}
async function inbound(req:Request) {
  requireToken(req,'CRM_WORKER_TOKEN');
  const {raw,signature} = z.object({raw:z.base64().max(600000),signature:z.string().max(256)}).parse(await body(req,650000));
  return acceptTeamupWebhook(Buffer.from(raw,'base64'),signature);
}
async function directInbound(req:Request) {
  if (!directTeamup()) throw new HttpError(404,'Route unavailable.');
  const signature=req.headers.get('teamup-signature') ?? '';
  if (!/^[a-f0-9]{64}$/.test(signature)) throw new HttpError(401,'Invalid Teamup signature.');
  const max=450000;
  if (Number(req.headers.get('content-length'))>max) throw new HttpError(413,'Request is too large.');
  const reader=req.body?.getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  if (reader) {
    try {
      for (;;) {
        const {done,value}=await reader.read();
        if (done) break;
        size+=value.byteLength;
        if (size>max) {
          await reader.cancel();
          throw new HttpError(413,'Request is too large.');
        }
        chunks.push(value);
      }
    } finally {reader.releaseLock();}
  }
  return acceptTeamupWebhook(Buffer.concat(chunks,size),signature);
}
async function acceptTeamupWebhook(bytes:Buffer,signature:string) {
  let payload:unknown;
  try {payload=JSON.parse(bytes.toString('utf8'));} catch {throw new HttpError(400,'Expected a JSON webhook.');}
  if (await mirrorWebhook(bytes,signature,payload)) return json({});
  const secret=process.env.TEAMUP_WEBHOOK_SECRET;
  if (!secret) throw new HttpError(401,'Invalid Teamup signature.');
  const calculated = createHmac('sha256',secret).update(bytes).digest('hex');
  if (!safeEqual(signature,calculated)) throw new HttpError(401,'Invalid Teamup signature.');
  const webhook = z.object({calendar:z.string().min(1).max(100),id:z.string().min(1).max(100),dispatch:z.array(z.object({
    trigger:z.string(),event:z.unknown()
  })).max(200)}).parse(payload);
  if (webhook.calendar!==teamupCalendarId()) throw new HttpError(403,'Unexpected Teamup calendar.');
  const ids = new Set<string>();
  const removed = new Set<string>();
  for (const item of webhook.dispatch) {
    if (!['event.created','event.modified','event.removed'].includes(item.trigger)) continue;
    const event=z.object({id:z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/)}).parse(item.event);
    ids.add(event.id);
    if (item.trigger==='event.removed') removed.add(event.id);
  }
  if (ids.size) await rpc('queue_teamup_delivery',{calendar_id:webhook.calendar,delivery_id:webhook.id,event_ids:[...ids],removed_ids:[...removed]});
  return json({});
}
async function route(req:Request,parts:string[]) {
  if (demo() && !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(req.headers.get('host') ?? '')) {
    throw new HttpError(403,'Demo is available on localhost.');
  }
  const method = req.method;
  if (parts[0]==='health' && method==='GET') return json({ok:true,mode:demo()?'demo':'live'});
  if (parts[0]==='voice' && parts[1]==='twiml' && parts.length===2 && method==='POST') return browserCallWebhook(req);
  if (parts[0]==='teamup' && parts[1]==='webhook' && parts.length===2 && method==='POST') return directInbound(req);
  if (parts[0]==='meta' && parts[1]==='webhook' && parts.length===3) return metaWebhook(req,parts[2]);
  if (parts[0]==='archive') return archive(req,parts);
  if (parts[0]==='internal' && method==='POST') {
    if (parts.length===2 && (parts[1]==='drive-tick' || parts[1]==='drive-check')) {
      requireToken(req,'CRM_DRIVE_WORKER_TOKEN');
      if (parts[1]==='drive-check') {
        try {return json(await verifyAssessmentDrive());}
        catch (error) {throw new HttpError(503,error instanceof Error?error.message:'Drive credential verification failed.');}
      }
      return json({processed:await processCompanyDrive()});
    }
    if (parts[1]==='teamup-inbound') return inbound(req);
    requireToken(req,'CRM_WORKER_TOKEN');
    if (parts[1]==='calendar-tick') return json({processed:await processMirrorJobs(demo()?60:2)});
    if (parts[1]==='tick') {
      if (!demo()) await rpc('recover_uploads');
      return json({processed:await processCalendarJobs()});
    }
  }
  if (method!=='GET') checkOrigin(req);
  if (parts[0]==='auth' && method==='POST' && parts.length===2 && ['login','logout'].includes(parts[1])) return auth(req,parts[1]);
  const session = await employeeSession();
  if (method==='GET' && parts[0]==='analytics' && parts.length===1) return json(await analyticsHistory(session));
  if (method==='GET' && parts[0]==='conversations' && parts[1]==='attachments' && [3,4].includes(parts.length)) {
    return metaAttachmentRequest(req,parts[2],parts[3],session);
  }
  if (parts[0]==='conversations' && parts.length===1) return json(await metaConversationRequest(req,()=>body(req),session));
  if (parts[0]==='project-workflow' && parts.length===1 && method==='POST') {
    const {op,...input}=projectWorkflowSchema.parse(await body(req));
    return json({id:await rpc<string>('project_workflow',{op,input},session)});
  }
  if (parts[0]==='project-workflow' && parts[1]==='start-imported' && parts.length===2 && method==='POST') {
    const input=startImportedProjectSchema.parse(await body(req));
    return json({id:await rpc<string>('start_imported_project',input,session)},201);
  }
  if (parts[0]==='net-metering' && parts.length===1) {
    if (method==='GET') {
      const target=new URL(req.url).searchParams.get('client_id');
      return json(await rpc('net_metering_board',{target:target===null?null:uuid.parse(target)},session));
    }
    if (method==='POST') {
      const {op,...input}=netMeteringSchema.parse(await body(req));
      const target=await rpc<string>('net_metering_write',{op,input},session);
      const [updated]=await rpc<unknown[]>('net_metering_board',{target},session);
      if (!updated) throw new HttpError(409,'The net metering application has changed. Refresh the board.');
      return json(updated);
    }
  }
  if (parts[0]==='calendars' && parts[1]==='description-image' && parts.length===2 && method==='POST') {
    return json(await uploadCalendarDescriptionImage(req,session));
  }
  if (parts[0]==='clients' && parts[2]==='call' && parts.length===3 && method==='POST') {
    return json(await startBrowserCall(uuid.parse(parts[1]),session));
  }
  if (parts[0]==='calendars') return json(await mirrorRequest(method,parts[1],req.url,()=>body(req),session));
  if (parts[0]==='clients' && parts[2]==='drive' && parts.length===3) {
    const client=uuid.parse(parts[1]);
    const connected=clientDriveConfigured();
    if (method==='GET') return json({connected,status:connected ? await rpc('client_drive_status',{client},session) : null});
    if (method==='POST' && connected) {
      if (!await rpc<boolean>('client_drive_retry',{client},session)) throw new HttpError(409,'No Drive jobs need a retry.');
      return json({});
    }
  }
  if (parts[0]==='clients' && method==='GET') {
    if (parts.length===1) return json(await rpc('client_directory',{},session));
    if (parts[1]==='progress' && parts.length===2) {
      const target_isb=z.string().trim().min(1).max(64).parse(new URL(req.url).searchParams.get('isb'));
      return json(await rpc('client_progress',{target_isb},session));
    }
    if (parts[2]==='assessments' && parts.length===3) {
      return json(await rpc('field_client_assessments',{client:uuid.parse(parts[1])},session));
    }
  }
  if (parts[0]==='field-assessments') {
    if (method==='POST' && parts.length===3 && parts[2]==='retry-drive') {
      if (!await rpc<boolean>('field_drive_retry',{submission:uuid.parse(parts[1])},session)) {
        throw new HttpError(409,'The archive is already running or archived.');
      }
      return json({});
    }
    if (method==='GET' && parts.length===4 && parts[2]==='photos') {
      const photo=uuid.parse(parts[3]);
      const item=await rpc<{key:string;mime:string}|null>('field_photo',{assessment:uuid.parse(parts[1]),photo},session);
      if (!item) throw new HttpError(404,'Assessment photo unavailable.');
      const blob=await downloadAssessmentPhoto(item.key,session);
      const ext=item.mime==='image/jpeg'?'jpg':item.mime.slice('image/'.length);
      if (new URL(req.url).searchParams.has('download')) return fileBody(blob,'Assessment photo.'+ext);
      return new Response(blob,{headers:{
        'Content-Type':item.mime,'Content-Disposition':'inline','Cache-Control':'private, no-store',
        'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"
      }});
    }
  }
  if (parts[0]==='snapshot' && method==='GET') {
    const data = await rpc<Snapshot>('crm_snapshot',{},session);
    const labels = demo() ? {'1':'Panay field visits','2':'Guimaras field visits'} :
      z.record(z.string(),z.string().min(1).max(100)).parse(JSON.parse(process.env.TEAMUP_CALENDAR_LABELS || '{}'));
    const calendars = data.calendarIds.map(id=>({id,label:labels[String(id)] ?? 'Teamup subcalendar '+id}));
    const configuredUrl=process.env.TEAMUP_STAFF_CALENDAR_URL ?? '';
    const accountCalendar=/^https:\/\/teamup\.com\/c\/([a-z0-9]+)(?:\/[a-z0-9-]+)?\/?$/i.exec(configuredUrl)?.[1];
    const teamupUrl=!demo() && accountCalendar && accountCalendar===process.env.TEAMUP_CALENDAR_ID?configuredUrl:null;
    const legacyCalendarManaged=await mirroredProvider(demo()?teamupCalendarId():process.env.TEAMUP_CALENDAR_ID);
    return json({employee:session.employee,demo:demo(),calendars,teamupUrl,teamupCalendar:teamupUrl?process.env.TEAMUP_CALENDAR_ID:null,
      legacyCalendarManaged,browserVoiceEnabled:browserVoiceEnabled(),data});
  }
  if (parts[0]==='extract' && method==='POST') {
    if (session.employee.role==='Engineer') throw new HttpError(403,'Intake access required.');
    return json(await extractDraft(extractionSchema.parse(await body(req)).text));
  }
  if (parts[0]==='employees' && method==='POST') return json({id:await approveEmployee(approvalSchema.parse(await body(req)),session)});
  if (parts[0]==='write' && method==='POST') {
    const input = writeSchema.parse(await body(req));
    if (['visit','cancel_visit','retry_visit','reconcile'].includes(input.op)
      && await mirroredProvider(demo()?teamupCalendarId():process.env.TEAMUP_CALENDAR_ID)) {
      throw new HttpError(409,'Use the Calendars screen to manage events on this mirrored Teamup calendar.');
    }
    const {op,...p} = input;
    if(input.op==='field_engineer') return json({id:await rpc<string>('set_field_engineer',{target:input.id,enabled:input.enabled},session)});
    if(input.op==='employee_team') return json({id:await rpc<string>('set_employee_team',{target:input.id,employee_team:input.team},session)},201);
    if(input.op==='client_stage') return json({id:input.note===undefined
      ? await rpc('set_client_stage',{target:input.id,stage:input.stage},session)
      : await rpc('set_client_progress',{target:input.id,stage:input.stage,note:input.note},session)},201);
    if(input.op==='calendar_event_file_prepare') requireCalendarWrites();
    const id = input.op==='inquiry_file_prepare'
      ? await rpc<string>('prepare_inquiry_file',{target:input.inquiry_id,file_name:input.name,file_size:input.size_bytes},session)
      : input.op==='calendar_event_file_prepare'
      ? await rpc<string>('prepare_calendar_event_file',{target:input.event_id,file_name:input.name,file_size:input.size_bytes},session)
      : await rpc<string>('crm_write',{op,p},session);
    if (demo() && ['visit','cancel_visit','retry','retry_visit','reconcile'].includes(op)) await processCalendarJobs();
    if (op==='file_prepare' || op==='inquiry_file_prepare' || op==='calendar_event_file_prepare') {
      const file = await getFile(id,session);
      if (demo()) return json({id,uploadUrl:'/api/files/'+id+'/demo-upload'});
      const {data,error} = await session.supabase!.auth.getSession();
      if (error || !data.session) throw new HttpError(401,'Sign in to upload.');
      return json({id,uploadUrl:env('SUPABASE_URL').replace(/\/$/,'')+'/storage/v1/object/crm-files/'+file!.object_key,
        headers:{Authorization:'Bearer '+data.session.access_token,apikey:env('SUPABASE_PUBLISHABLE_KEY')}});
    }
    if(op==='inquiry') {
      if(demo()) {
        const [inquiry]=await demoQuery<{client_id:string|null}>('select client_id from public.inquiries where id=$1',[id],session.employee.id);
        return json({id,client_id:inquiry.client_id},201);
      }
      const {data,error}=await session.supabase!.from('inquiries').select('client_id').eq('id',id).single();
      if(error) throw error;
      return json({id,client_id:data.client_id},201);
    }
    return json({id},201);
  }
  if (parts[0]==='assessments' && method==='POST') {
    const input = writeSchema.parse({...(await body(req)),op:'assessment',id:parts[1]});
    const {op,...p} = input;
    return json({id:await rpc('crm_write',{op,p},session)});
  }
  if (parts[0]==='files') {
    const file = await getFile(parts[1],session);
    if (!file) throw new HttpError(404,'File unavailable.');
    if (method==='GET' && !parts[2] && file.available) return fileBody(await downloadFile(file.object_key,session),file.name);
    if (method==='POST' && file.calendar_event_id) {
      requireCalendarWrites();
      if (!await rpc<boolean>('calendar_event_access',{target:file.calendar_event_id,editing:true},session)) {
        throw new HttpError(403,'Calendar edit access required.');
      }
    }
    if (method==='POST' && parts[2]==='demo-upload' && demo() && !file.available && file.uploader===session.employee.id) {
      if (Number(req.headers.get('content-length'))>file.size_bytes) throw new HttpError(413,'File size changed.');
      const data = await req.arrayBuffer();
      if (data.byteLength!==file.size_bytes) throw new HttpError(422,'File size changed.');
      await writeDemoFile(file.object_key,data);
      return json({});
    }
    if (method==='POST' && parts[2]==='complete' && file.uploader===session.employee.id) {
      if (!file.available && await storedSize(file.object_key)!==file.size_bytes) throw new HttpError(422,'Uploaded size does not match.');
      await rpc('finalize_file',{target:file.id,employee:session.employee.id});
      return json({id:file.id});
    }
  }
  throw new HttpError(404,'Route unavailable.');
}
async function handler(req:Request,context:{params:Promise<{parts:string[]}>}) {
  try {return await route(req,(await context.params).parts);}
  catch(error) {
    if (error instanceof HttpError) return json({error:error.message},error.status);
    if (error instanceof ZodError) return json({error:'Check '+(error.issues[0]?.path.join(' ') || 'the submitted values')+'.'},422);
    console.error('CRM request failed',error instanceof Error ? error.message : 'Database or service error');
    return json({error:'The request could not be completed. Please try again.'},500);
  }
}
export {handler as GET,handler as POST};
