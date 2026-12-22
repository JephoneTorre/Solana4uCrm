import {randomBytes, createHmac, timingSafeEqual} from 'node:crypto';
import {readFile, mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {cookies} from 'next/headers';
import {createServerClient} from '@supabase/ssr';
import {createClient} from '@supabase/supabase-js';
import {PGlite} from '@electric-sql/pglite';
import type {Employee,EmployeeTeam} from './model';

export class HttpError extends Error {
  constructor(public status:number, message:string) { super(message); }
}
export const demo = () => process.env.CRM_MODE === 'demo';
export function env(name:string) {
  const value = process.env[name];
  if (!value) throw new HttpError(503, 'This service has not been configured.');
  return value;
}
export const demoRoot = () => path.resolve(/*turbopackIgnore: true*/ process.env.CRM_DEMO_DIR || '.crm-demo');
const globalDemo = globalThis as typeof globalThis & {crmDatabase?:Promise<PGlite>; crmSecret?:Buffer};
const demoSecret = () => globalDemo.crmSecret ??= randomBytes(32);
export async function demoDatabase() {
  return globalDemo.crmDatabase ??= (async () => {
    await mkdir(demoRoot(),{recursive:true});
    const db = await PGlite.create(path.join(demoRoot(),'postgres'));
    const check = await db.query("select to_regclass('public.clients') as clients");
    if (!check.rows[0] || !(check.rows[0] as {clients:unknown}).clients) {
      await db.transaction(async tx => {
        for (const file of ['demo/auth.sql','supabase/migrations/202612080001_crm.sql','supabase/migrations/202612080002_operations.sql','demo/sample.sql']) {
          await tx.exec(await readFile(/*turbopackIgnore: true*/ file,'utf8'));
        }
      });
    }
    const upgrades = [
      ['public.prepare_inquiry_file(uuid,text,integer)','supabase/migrations/202612080004_inquiry_attachments.sql'],
      ['public.set_client_stage(uuid,public.lead_stage)','supabase/migrations/202612080005_client_stage.sql'],
      ['public.queue_teamup_delivery(text,text,text[],text[])','supabase/migrations/202612080006_teamup_visits.sql'],
      ['public.claim_calendar_work()','supabase/migrations/202612080007_calendar_mirror.sql'],
      ['public.calendar_sync_activity()','supabase/migrations/202612090008_calendar_sync_recovery.sql'],
      ['public.calendar_change_scan_history','supabase/migrations/202612090009_calendar_change_polling.sql'],
      ['public.calendar_event_popup(uuid)','supabase/migrations/202612090010_calendar_event_popup.sql'],
      ['public.client_directory()','supabase/migrations/202612100011_client_directory.sql'],
      ['public.directory_title_name(jsonb,text)','supabase/migrations/202612100012_client_inventory.sql'],
      ['public.calendar_permission_refresh_installed()','supabase/migrations/202612100013_calendar_permission_refresh.sql'],
      ['storage.objects','demo/field-storage.sql'],
      ['public.field_assignments()','supabase/migrations/202612120014_field_assessments.sql'],
      ['public.field_client_card(uuid)','supabase/migrations/202612120015_field_client_cards.sql'],
      ['public.field_client_directory()','supabase/migrations/202612120016_field_directory_uploads.sql'],
      ['public.client_drive_claim()','supabase/migrations/202612120017_client_drive.sql'],
      ['public.calendar_event_client_isb(uuid,jsonb)','supabase/migrations/202612150020_calendar_event_client_isb.sql'],
      ['public.residential_installation_reminder_candidates()','supabase/migrations/202612150021_residential_installation_reminders.sql'],
      ['public.claim_calendar_create(uuid)','supabase/migrations/202612150022_immediate_calendar_create.sql'],
      ['public.set_residential_incharge_title_policy()','supabase/migrations/202612150023_residential_incharge_titles.sql'],
      ['public.net_metering_board(uuid)','supabase/migrations/202612160024_net_metering.sql'],
      ['enum:Project Complete','supabase/migrations/202612160025_project_stages.sql'],
      ['public.project_workflow(text,jsonb)','supabase/migrations/202612160026_project_workflow.sql'],
      ['public.project_workflow_before_progress_changes(text,jsonb)','supabase/migrations/202612170027_project_progress.sql'],
      ['public.canonical_asb_id(text)','supabase/migrations/202612170028_asb_client_ids.sql'],
      ['public.prevent_duplicate_inquiry()','supabase/migrations/202612170029_duplicate_inquiries.sql'],
      ['public.crm_write_before_inquiry_directory(text,jsonb)','supabase/migrations/202612170030_inquiry_directory_duplicates.sql'],
      ['public.start_imported_project(text,text,public.lead_stage,boolean)','supabase/migrations/202612170031_start_imported_project.sql'],
      ['public.sync_teamup_follow_up(text,integer[])','supabase/migrations/202612170032_teamup_follow_up_progress.sql'],
      ['public.sync_residential_follow_up(text,integer[])','supabase/migrations/202612170033_all_teamup_follow_up_calendars.sql'],
      ['public.residential_done_events()','supabase/migrations/202612170034_residential_done_events.sql'],
      ['public.set_employee_team(uuid,public.employee_team)','supabase/migrations/202612220035_employee_teams.sql'],
      ['public.meta_ingest(jsonb)','supabase/migrations/202612220036_meta_conversations.sql'],
      ['public.seed_demo_meta_conversations()','demo/meta-conversations.sql'],
      ['public.seed_demo_calendars()','demo/calendars.sql'],
    ];
    for(const [signature,file] of upgrades) {
      const lookup=signature.includes('(')?'to_regprocedure':'to_regclass';
      const upgrade=signature.startsWith('enum:')
        ? await db.query<{installed:boolean}>("select exists(select 1 from pg_enum where enumtypid='public.lead_stage'::regtype and enumlabel=$1) as installed",[signature.slice(5)])
        : await db.query<{installed:boolean}>(`select ${lookup}($1) is not null as installed`,[signature]);
      if(!upgrade.rows[0].installed) await db.transaction(async tx=>tx.exec(await readFile(/*turbopackIgnore: true*/ file,'utf8')));
    }
    return db;
  })();
}
export async function demoQuery<T>(sql:string, args:unknown[] = [], employee?:string) {
  const db = await demoDatabase();
  if (!employee) return (await db.query<T>(sql,args)).rows;
  return db.transaction(async tx => {
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[employee]);
    await tx.exec('set local role authenticated');
    return (await tx.query<T>(sql,args)).rows;
  });
}
export const liveAdmin = () => createClient(env('SUPABASE_URL'),env('SUPABASE_SERVICE_ROLE_KEY'),{
  auth:{persistSession:false,autoRefreshToken:false}
});
export async function mirroredProvider(provider:string|undefined) {
  if (!provider) return false;
  if (demo()) return (await demoQuery('select id from public.calendar_connections where provider_id=$1 and enabled',[provider])).length>0;
  const {data,error}=await liveAdmin().from('calendar_connections').select('id').eq('provider_id',provider).eq('enabled',true).maybeSingle();
  if (error?.code==='PGRST205' || error?.code==='42P01') return false;
  if (error) throw error;
  return !!data;
}
export async function liveSession() {
  const jar = await cookies();
  return createServerClient(env('SUPABASE_URL'),env('SUPABASE_PUBLISHABLE_KEY'),{
    cookies:{getAll:()=>jar.getAll(),setAll:items=>items.forEach(({name,value,options})=>jar.set(name,value,{...options,
      httpOnly:true,sameSite:'lax',secure:(process.env.PUBLIC_ORIGIN ?? '').startsWith('https:')}))}
  });
}
export function safeEqual(a:string,b:string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length===right.length && timingSafeEqual(left,right);
}
function signDemo(value:string) {return createHmac('sha256',demoSecret()).update(value).digest('base64url');}
export async function setDemoSession(id:string) {
  const value = id + '.' + (Date.now()+8*3600000);
  (await cookies()).set('crm-demo',value+'.'+signDemo(value),{httpOnly:true,sameSite:'lax',path:'/',maxAge:28800});
}
async function demoId() {
  const [id,expires,signature] = ((await cookies()).get('crm-demo')?.value ?? '').split('.');
  return signature && Number(expires)>Date.now() && safeEqual(signature,signDemo(id+'.'+expires)) ? id : null;
}
export async function employeeSession() {
  let employee:Employee|null = null;
  let supabase:Awaited<ReturnType<typeof liveSession>>|undefined;
  if (demo()) {
    const id = await demoId();
    if (id) employee = (await demoQuery<Employee>('select * from public.employees where id=$1 and active',[id],id))[0] ?? null;
  } else {
    supabase = await liveSession();
    const {data:{user}} = await supabase.auth.getUser();
    if (user?.email) {
      const result = await supabase.from('employees').select('*').eq('id',user.id).eq('active',true).maybeSingle();
      if (result.data?.email===user.email.toLowerCase()) employee = result.data;
    }
  }
  if (!employee) throw new HttpError(401,'Sign in with an approved employee email.');
  return {employee,supabase};
}
export type EmployeeSession = Awaited<ReturnType<typeof employeeSession>>;
type RpcArgs = Record<string,unknown>;
const bindings:Record<string,string[]> = {
  crm_snapshot:[],client_directory:[],client_progress:['target_isb'],set_client_progress:['target','stage','note'],
  net_metering_board:['target'],net_metering_write:['op','input'],
  project_workflow:['op','input'],
  start_imported_project:['target_isb','client_name','target_stage','requested'],
  sync_teamup_follow_up:['connection_id','follow_up_ids'],
  set_field_engineer:['target','enabled'],
  set_employee_team:['target','employee_team'],
  meta_ingest:['deliveries'],meta_conversations:['target','start_at','channel_filter','search_text'],
  meta_update_thread:['target','op','selection','seen_at'],meta_reserve_reply:['target','request_id','reply_text'],
  meta_finish_reply:['request_id','outcome','message_id'],
  crm_write:['op','p'],finalize_file:['target','employee'], claim_job:['job_kind'],
  finish_job:['job_id','token','kind_filter','outcome'], queue_teamup_delivery:['calendar_id','delivery_id','event_ids','removed_ids'],archive_object:['job_id','token'],
  approve_employee:['target','employee_email','employee_name','employee_role','actor'],recover_uploads:[],
  mark_create:['job_id','token','calendar_id'],prepare_inquiry_file:['target','file_name','file_size'],set_client_stage:['target','stage'],
  calendar_snapshot:['first_day','last_day','client_filter'],calendar_setup:['connection','settings'],calendar_sync_activity:[],
  residential_done_events:[],
  calendar_event_popup:['target'],calendar_event_access:['target','editing'],add_calendar_event_comment:['target','content'],
  prepare_calendar_event_file:['target','file_name','file_size'],create_calendar_event_once:['request','input','allow_writes'],
  calendar_action:['op','input','allow_writes'],queue_calendar_scans:['connection'],queue_calendar_webhook:['connection','delivery','items'],
  claim_calendar_work:[],checkpoint_calendar_write:['job_id','token','progress'],finish_calendar_work:['job_id','token','outcome'],
  claim_calendar_create:['target'],
  field_client_assessments:['client'],field_photo:['assessment','photo'],field_drive_retry:['submission'],
  field_drive_claim:[],field_drive_checkpoint:['submission','lease','progress','collection','needs_create'],
  field_drive_finish:['submission','lease','outcome','detail'],
  client_drive_claim:[],client_drive_reserve:['job','lease','item'],client_drive_finish:['job','lease','outcome','detail','folder'],
  client_drive_status:['client'],client_drive_retry:['client']
};
export async function rpc<T>(name:keyof typeof bindings,args:RpcArgs = {},session?:EmployeeSession):Promise<T> {
  try {
    if (demo()) {
      const fields = name==='approve_employee' && 'employee_team' in args
        ? [...bindings[name],'employee_team'] : bindings[name];
      const parameters = fields.map((field,index)=>field+' => $'+(index+1));
      const rows = await demoQuery<{value:T}>('select public.'+name+'('+parameters.join(',')+') as value',
        fields.map(field=>args[field]),session?.employee.id);
      return rows[0].value;
    }
    const result = await (session?.supabase ?? liveAdmin()).rpc(name,args);
    if (result.error) throw result.error;
    return result.data as T;
  } catch (error) {
    const issue = error as {code?:string;message?:string};
    if (name.startsWith('meta_') && ['PGRST202','42883'].includes(issue.code ?? '')) {
      throw new HttpError(503,'Conversations needs database migration 202612220036_meta_conversations.sql.');
    }
    if (['PGRST202','42883'].includes(issue.code ?? '') &&
      (name==='set_employee_team' || (name==='approve_employee' && 'employee_team' in args))) {
      throw new HttpError(503,'Employee teams need database migration 202612220035_employee_teams.sql.');
    }
    if ((name==='set_field_engineer' && ['PGRST202','42883'].includes(issue.code ?? '')) ||
      (name==='project_workflow' && issue.message==='Unknown project action.' && ['back','assign_assessment'].includes(String(args.op)))) {
      throw new HttpError(503,'Apply 202612170027_project_progress.sql to enable stage rollback and field assignments.');
    }
    if (name==='project_workflow' && ['PGRST202','42883'].includes(issue.code ?? '')) {
      throw new HttpError(503,'Project progress needs the latest CRM database migrations.');
    }
    if (name.startsWith('net_metering_') && ['PGRST202','42883'].includes(issue.code ?? '')) {
      throw new HttpError(503,'Net metering needs database migration 202612160024_net_metering.sql.');
    }
    if (name==='residential_done_events' && ['PGRST202','42883'].includes(issue.code ?? '')) {
      throw new HttpError(503,'Residential event lookup is unavailable.');
    }
    if (name.startsWith('client_drive_') && ['PGRST202','42883'].includes(issue.code ?? '')) {
      throw new HttpError(503,'The Google Drive archive migrations still need to be applied.');
    }
    if (name.startsWith('field_') && ['PGRST202','42883'].includes(issue.code ?? '')) {
      throw new HttpError(503,'Apply 202612120014_field_assessments.sql to enable field assessments.');
    }
    if (['PGRST202','42883'].includes(issue.code ?? '') && ['client_directory','client_progress','set_client_progress'].includes(name)) {
      throw new HttpError(503,'Apply 202612100011_client_directory.sql to enable the client directory and progress tracker.');
    }
    if (['PGRST202','42883'].includes(issue.code ?? '') &&
      ['calendar_event_popup','add_calendar_event_comment','prepare_calendar_event_file','create_calendar_event_once'].includes(name)) {
      throw new HttpError(503,'Apply 202612090010_calendar_event_popup.sql to enable event details, comments and attachments.');
    }
    if (['PGRST202','42883'].includes(issue.code ?? '') &&
      ['calendar_snapshot','calendar_setup','calendar_action','queue_calendar_scans','calendar_sync_activity'].includes(name)) {
      throw new HttpError(503,session?.employee.role==='Admin'
        ? 'Supabase calendar setup is incomplete. Apply CRM migrations through 202612090008_calendar_sync_recovery.sql.'
        : 'Teamup calendars are unavailable while the CRM administrator finishes database setup.');
    }
    if (issue.code==='42501') throw new HttpError(403,'You do not have access to this record or action.');
    if (issue.code==='23505') throw new HttpError(409,'A record with this identifier already exists. Refresh and confirm the match.');
    if (issue.code==='P0001') throw new HttpError(409,issue.message ?? 'The record changed. Refresh and try again.');
    if (issue.code==='23514') throw new HttpError(422,'Check the date range, required reason, or entered values.');
    throw error;
  }
}
export async function approveEmployee(input:{email:string;name:string;role:string;team?:EmployeeTeam;password?:string},session:EmployeeSession) {
  if (session.employee.role!=='Admin') throw new HttpError(403,'Administrator access required.');
  let id:string;
  if (demo()) {
    const created = await demoQuery<{id:string}>(
      'insert into auth.users(id,email) values(gen_random_uuid(),$1) on conflict(email) do update set email=excluded.email returning id',[input.email]);
    id = created[0].id;
  } else {
    const admin = liveAdmin();
    let createdId:string|undefined;
    if(input.password) {
      const {data,error} = await admin.auth.admin.createUser({email:input.email,password:input.password,email_confirm:true});
      if (error?.code==='weak_password') throw new HttpError(422,'Choose a stronger initial password.');
      if (error && error.code !== 'email_exists' && error.code !== 'user_already_exists') throw new HttpError(409,'Could not provision this email.');
      createdId=data.user?.id;
    }
    if (createdId) id=createdId;
    else {
      let found:string|undefined;
      for (let page=1;!found;page++) {
        const result = await admin.auth.admin.listUsers({page,perPage:100});
        if (result.error) throw result.error;
        found = result.data.users.find(user=>user.email?.toLowerCase()===input.email)?.id;
        if (result.data.users.length<100) break;
      }
      if (!found) throw new HttpError(422,'Set an initial password for this new employee.');
      id = found;
    }
  }
  return rpc('approve_employee',{target:id,employee_email:input.email,employee_name:input.name,employee_role:input.role,actor:session.employee.id,
    ...(input.team ? {employee_team:input.team} : {})});
}
export function objectPath(key:string) {
  if (!/^[\da-f-]{36}\/[\da-f-]{36}$/i.test(key)) throw new HttpError(404,'File unavailable.');
  return path.join(demoRoot(),'objects',...key.split('/'));
}
export async function writeDemoFile(key:string,file:ArrayBuffer) {
  const destination = objectPath(key);
  await mkdir(path.dirname(destination),{recursive:true});
  try {await writeFile(destination,Buffer.from(file),{flag:'wx'});}
  catch(error) {if ((error as NodeJS.ErrnoException).code!=='EEXIST') throw error;}
}
export async function downloadFile(key:string,session?:EmployeeSession) {
  if (demo()) return new Blob([await readFile(objectPath(key))]);
  const {data,error} = await (session?.supabase ?? liveAdmin()).storage.from('crm-files').download(key);
  if (error || !data) throw new HttpError(404,'File unavailable.');
  return data;
}
export async function storedSize(key:string) {
  if (demo()) {
    try {return (await downloadFile(key)).size;}
    catch(error) {
      if((error as NodeJS.ErrnoException).code==='ENOENT') throw new HttpError(404,'Upload has not reached Storage.');
      throw error;
    }
  }
  const {data,error} = await liveAdmin().storage.from('crm-files').info(key);
  if (error || !data) throw new HttpError(404,'Upload has not reached Storage.');
  return data.size;
}
