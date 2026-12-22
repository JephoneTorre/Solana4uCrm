export const stages = ['Inquiry','Site Assessment','Proposal','Follow-up','Follow-up Visit','Closed Won','Closed Lost',
  'Contract Signing','Installation','System Turnover','Net Metering','Project Complete'] as const;
export const projectStages = ['Inquiry','Site Assessment','Quotation and Follow-up','Contract Signing','Installation',
  'System Turnover','Net Metering','Project Complete','Closed Lost'] as const;
export const importedProjectStages = ['Inquiry','Site Assessment','Proposal','Contract Signing','Installation','System Turnover','Net Metering'] as const;
export type ProjectStage = typeof projectStages[number];
export function projectStage(stage:typeof stages[number]):ProjectStage {
  if (stage==='Proposal' || stage==='Follow-up' || stage==='Follow-up Visit') return 'Quotation and Follow-up';
  return stage==='Closed Won' ? 'Contract Signing' : stage;
}
export const roles = ['Admin','Sales/Intake','Dispatch','Engineer'] as const;
export const employeeTeams = ['Installation','Marketing','Technical','Admin'] as const;
export const demoPassword = 'Solana4U-Demo!';
export const taskStatuses = ['To Do','In Progress','Pending','Done'] as const;
export const proposalStatuses = ['Draft','Sent','Accepted','Declined'] as const;
export const sources = ['Messenger','Instagram','WhatsApp','Phone','Walk-in'] as const;
export const visitKinds = ['Site Assessment','Follow-up Visit'] as const;
export const draftFields = {name:'Client name',contact:'Phone or email',address:'Site address',interest:'Product interest',notes:'Inquiry notes',proposed_visit:'Proposed date or time'};
export const demoMessage = 'Name: Elena Ramos\nContact: 0917 000 1042\nAddress: Pavia, Iloilo\nInterest: 5 kW hybrid solar\nNotes: Please send an estimate. I can share my electric bill.\nVisit: Next Saturday morning';

export type Role = typeof roles[number];
export type EmployeeTeam = typeof employeeTeams[number];
export type Employee = {id:string; email:string; name:string; role:Role; team?:EmployeeTeam|null; active:boolean; field_engineer?:boolean};
export type Calendar = {id:number;label:string};
export type Client = {id:string; isb:string; name:string; contact:string; address:string; interest:string; stage:typeof stages[number];
  net_metering_requested?:boolean|null; owner:string|null; next_action:string; archive_folder:string|null};
export type Draft = Record<keyof typeof draftFields,string> & {uncertain:string[]};
export type Inquiry = {id:string; client_id:string|null; source:typeof sources[number]; raw_text:string; draft:Draft; created_at:string};
export type Task = {id:string; client_id:string; title:string; assignee:string; status:typeof taskStatuses[number]; due_date:string|null; pending_reason:string|null; next_check:string|null};
export type Visit = {id:string; client_id:string; kind:typeof visitKinds[number]; engineer:string; calendar_ids:number[]; starts_at:string; ends_at:string; address:string; notes:string; status:'Tentative'|'Scheduled'|'Cancelled'; sync_status:'Not scheduled'|'Queued'|'Synced'|'Error'; sync_error:string|null; teamup_calendar_id:string|null; teamup_id:string|null; teamup_version:string|null; revision:string; remote_title:string|null; remote_engineer:string|null; assessment?:Record<string,unknown>};
export type ClientFile = {id:string; client_id:string|null; inquiry_id:string|null; calendar_event_id?:string|null; uploader:string; name:string; object_key:string; size_bytes:number; available:boolean; archive_status:string; archived_path:string|null; created_at:string};
export type Proposal = {id:string; client_id:string; title:string; amount:number|null; status:typeof proposalStatuses[number]; notes:string};
export type Activity = {id:number; client_id:string|null; actor:string|null; entity:string; action:string; entity_id:string; changes:Record<string,{from:unknown;to:unknown}>; created_at:string};
export type Job = {id:string; kind:'archive'|'teamup'|'inbound'|'calendar-write'|'calendar-read'|'calendar-scan'; resource_id:string; state:string; error:string|null; attempts:number};
export type Snapshot = {calendarIds:number[]; employees:Employee[]; clients:Client[]; inquiries:Inquiry[]; tasks:Task[]; visits:Visit[]; files:ClientFile[]; proposals:Proposal[]; activity:Activity[]; jobs:Job[]};
export const emptyDraft:Draft = {name:'',contact:'',address:'',interest:'',notes:'',proposed_visit:'',uncertain:[]};

export function clientCallHref(contact:string):string|undefined {
  const phone=contact.trim();
  // This free-text field can also contain an email or other contact information.
  if (!/^\+?(?:\d|\(\d+\))(?:\d|\(\d+\)|[ .-]+(?=[\d(]))*$/.test(phone)) return;
  const dialable=phone.replace(/[ ().-]/g,'');
  if (!/^\+?\d{7,15}$/.test(dialable)) return;
  return 'tel:'+dialable;
}

export function clientBrowserPhone(contact:string):string|undefined {
  const phone=clientCallHref(contact)?.slice(4);
  if (!phone) return;
  const international=phone.startsWith('0') ? '+63'+phone.slice(1) : phone;
  if (/^\+63(?:9\d{9}|[2-8]\d{7,9})$/.test(international)) return international;
}

export function descriptionPhoneLinks(description:string) {
  const text=description.replace(/&nbsp;|&#160;|[\u00a0\u202f]/gi,' ').replace(/[\u2010-\u2015]/g,'-');
  const fullNumbers=text.matchAll(/(?<![\p{L}\p{N}_@+])(?<![\p{L}\p{N}][_-])(?:\+?63[ \t.-]*(?:\([2-9]\d{0,2}\)|[2-9])|\(0[2-9]\d{0,2}\)|0[2-9])(?:[ \t.-]*\d){7,10}(?![\p{L}\p{N}_@])/gu);
  const labelledMobiles=text.matchAll(/\b(?:phone|mobile|cell(?:phone)?|contact|tel(?:ephone)?)(?:[ \t]+(?:number|no\.?))?[ \t]*[:#]?[ \t]*(9(?:[ \t.-]*\d){9})(?![\p{L}\p{N}_@])/giu);
  const candidates=[...Array.from(fullNumbers,match=>({label:match[0],index:match.index})),
    ...Array.from(labelledMobiles,match=>({label:match[1],index:match.index}))].sort((a,b)=>a.index-b.index);
  const links=new Map<string,{label:string;href:string}>();
  for (const candidate of candidates) {
    const label=candidate.label.replace(/\t/g,' ');
    const phone=clientBrowserPhone(label.startsWith('63')?'+'+label:label.startsWith('9')?'0'+label:label);
    if (phone && !links.has(phone)) links.set(phone,{label,href:'tel:'+phone});
  }
  return [...links.values()];
}

export const manilaDay = (date = new Date()) => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila'}).format(date);
export const localVisit = (value: string) => new Date(new Date(value).getTime()+8*3600000).toISOString().slice(0,16);
export const visitLabel = (value: string) => new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(value));
