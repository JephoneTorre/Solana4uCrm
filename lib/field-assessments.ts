import {HttpError,demo,downloadFile,env,liveAdmin,rpc,type EmployeeSession} from './server';
import {archiveAssessment,AssessmentDrive,type DriveJob} from './field-drive';
import {archiveClientDrive,type ClientDriveJob} from './client-drive';

export async function downloadAssessmentPhoto(key:string,session?:EmployeeSession) {
  if (demo()) return downloadFile(key);
  const {data,error}=await (session?.supabase ?? liveAdmin()).storage.from('field-assessments').download(key);
  if (error || !data) throw new HttpError(404,'Assessment photo unavailable.');
  return data;
}

function companyDrive() {
  if (demo()) throw new HttpError(503,'Company Drive is unavailable in the local demo.');
  return new AssessmentDrive({
    root:env('CRM_DRIVE_ROOT_ID'),sharedDrive:process.env.CRM_DRIVE_SHARED_ID || undefined,
    expectedEmail:env('CRM_DRIVE_ACCOUNT'),clientId:env('CRM_DRIVE_OAUTH_CLIENT_ID'),
    clientSecret:env('CRM_DRIVE_OAUTH_CLIENT_SECRET'),refreshToken:env('CRM_DRIVE_OAUTH_REFRESH_TOKEN')
  });
}

export function verifyAssessmentDrive() {
  return companyDrive().preflight();
}

export const clientDriveEnabled=()=>!demo() && process.env.CRM_CLIENT_DRIVE_ENABLED==='true';
export const clientDriveConfigured=()=>clientDriveEnabled() && [
  'CRM_DRIVE_ROOT_ID','CRM_DRIVE_ACCOUNT','CRM_DRIVE_OAUTH_CLIENT_ID','CRM_DRIVE_OAUTH_CLIENT_SECRET',
  'CRM_DRIVE_OAUTH_REFRESH_TOKEN','CRM_DRIVE_WORKER_TOKEN'
].every(key=>!!process.env[key]);

export async function processCompanyDrive() {
  const clients=clientDriveEnabled();
  const assessments=process.env.CRM_DRIVE_ENABLED==='true';
  if (!clients && !assessments) throw new HttpError(503,'Drive archiving is disabled.');
  const drive=companyDrive();
  const count=clients ? await archiveClientDrive({
    claim:()=>rpc<ClientDriveJob|null>('client_drive_claim'),
    reserve:(job,item)=>rpc<boolean>('client_drive_reserve',{job:job.id,lease:job.lease_token,item}),
    finish:(job,outcome,detail,folder)=>rpc<boolean>('client_drive_finish',{job:job.id,lease:job.lease_token,outcome,detail,folder}),
    download:downloadFile
  },drive) : 0;
  return count+(assessments ? await processAssessmentDrive(drive) : 0);
}

function processAssessmentDrive(drive:AssessmentDrive) {
  return archiveAssessment({
    claim:()=>rpc<DriveJob|null>('field_drive_claim'),
    checkpoint:(job,progress,collection)=>rpc<boolean>('field_drive_checkpoint',{
      submission:job.id,lease:job.lease_token,progress,collection:collection?.id ?? null,needs_create:collection?.create ?? false
    }),
    finish:(job,outcome,detail)=>rpc<boolean>('field_drive_finish',{submission:job.id,lease:job.lease_token,outcome,detail}),
    photo:async (job,photo)=>new Uint8Array(await (await downloadAssessmentPhoto(job.id+'/'+photo.id)).arrayBuffer())
  },drive);
}
