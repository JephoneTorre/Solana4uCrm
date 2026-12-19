export const calendarIds=['ceramico','commercial','general','residential','services','technical'] as const;
export const maxDescriptionImages=5;
export const maxDescriptionImageBytes=10*1024*1024;
export function calendarColorText(color:string) {
  const [r,g,b]=[1,3,5].map(offset=>{
    const value=parseInt(color.slice(offset,offset+2),16)/255;
    return value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4;
  });
  return 0.2126*r+0.7152*g+0.0722*b>0.179?'#000':'#fff';
}
export type CalendarConnection = {
  id:string;name:string;provider_id?:string|null;staff_url:string|null;subcalendars:number[];
  enabled:boolean;writes_enabled:boolean;can_edit:boolean;last_sync_at?:string|null;sync_error?:string|null;
  view_roles?:string[];edit_roles?:string[];past_days?:number;future_days?:number;
};
export type CalendarDetails = {
  title:string;start_dt:string;end_dt:string;all_day:boolean;location:string;who:string;notes:string;subcalendar_ids:number[];
  directory_isb?:string|false;
};
export type CalendarEvent = {
  id:string;calendar_id:string;teamup_id:string|null;version:string|null;client_id?:string|null;visit_id?:string;
  auto_incharge_title?:boolean;
  details:CalendarDetails;baseline:CalendarDetails|null;recurring:boolean;cancelled:boolean;
  sync_status:'Pending'|'Synced'|'Failed';sync_error:string|null;revision:string;
  conflict:{details?:CalendarDetails;version?:string;cancelled?:boolean;partial?:boolean}|null;
};
export type InstallationReminder = Pick<CalendarEvent,'id'|'calendar_id'|'sync_status'> & {
  isb:string;name:string;details:Pick<CalendarDetails,'title'|'start_dt'|'all_day'|'location'>;
};

function isbTitleStart(title:string) {
  return title.search(/(?<![a-z0-9])(?:ISB|ASB)(?=[_ #:-]*\d|[_ #:-]+[a-z])/i);
}

function residentialTitleParts(title:string) {
  const isbIndex=isbTitleStart(title);
  const beforeIsb=isbIndex>0?title.slice(0,isbIndex):'';
  const prefix=beforeIsb.includes('*') || /^\s*done\s*$/i.test(beforeIsb)
    ?beforeIsb
    :title.match(/^(?:\*{2,})?(?:[A-Z][A-Z0-9 -]{0,18}\*{2,})+/i)?.[0] ?? '';
  const labels=prefix.split(/\*+/).map(label=>label.trim()).filter(Boolean);
  return {labels,body:title.slice(prefix.length).trimStart()};
}

export function inchargeAcronym(name:string) {
  return name.trim().replace(/^(?:(?:ENGR|ELEC|BM)\.?\s+)+/i,'')
    .split(/\s+/).map(part=>part.match(/\p{L}/u)?.[0].toUpperCase() ?? '').join('');
}

export function formatResidentialTitle(title:string,assigned:string[],known:string[],markDone=false) {
  const {labels,body}=residentialTitleParts(title);
  const acronyms=[...new Set(assigned.filter(Boolean))];
  const hasDone=markDone || labels.some(label=>label.toUpperCase()==='DONE');
  const otherLabels=labels.filter(label=>label.toUpperCase()!=='DONE' &&
    (!acronyms.length || !known.includes(label.toUpperCase())));
  const prefix=[...acronyms,...(hasDone?['DONE']:[]),...otherLabels];
  return prefix.length?'**'+prefix.join('**')+'**'+body:body;
}

export function isResidentialDoneEvent(event:{calendar_id:string;details:Pick<CalendarDetails,'title'>}) {
  if (event.calendar_id!=='residential') return false;
  const title=event.details.title;
  const isbIndex=isbTitleStart(title);
  const labels=isbIndex<0?title:title.slice(0,isbIndex);
  return /(?:^|\*)\s*DONE(?=\s*(?:\*|$))/i.test(labels);
}
export type CalendarSyncActivity = {pending:number;running:number;oldest:string;retry_error:string|null};
export type CalendarCreateSync = {status:CalendarEvent['sync_status'];error?:string};
export type CalendarSaveResult = {id:string;sync?:CalendarCreateSync};
export type CalendarSnapshot = {connections:CalendarConnection[];events:CalendarEvent[];
  sync_activity?:Record<string,CalendarSyncActivity>;worker_configuration_error?:string};
export type CalendarSearchResult = {id:string;calendar_id:string;calendar_name:string;title:string;start:string};
export type TeamupSubcalendar = {id:number;name:string;color?:string;readonly?:boolean};
export const isTeamupFollowUpCall = (name:string) => /^IS[\s\p{Pd}]+FOLLOW[\s\p{Pd}]+UP[\s\p{Pd}]+CALL$/iu.test(name.trim());
export type InchargeField = {min:number;max:number;options:{id:string;name:string;active:boolean;color?:string;emoji?:string}[]};
export type TeamupImage = {src:string;alt:string};
export type CalendarComment = {id:string;body:string;actor:string;created_at:string};
export type TeamupComment = CalendarComment & {images:TeamupImage[]};
export type CalendarPopup = {
  event:CalendarEvent;connection:CalendarConnection;created_at:string|null;updated_at:string|null;
  client_isb?:string|null;
  incharge_ids?:string[];
  history:{id:number;action:string;created_at:string;actor:string|null;previous_start:string|null;current_start:string|null;
    previous_status:string|null;current_status:string|null;changed_fields:string[]}[];
  comments:CalendarComment[];
  files:{id:string;name:string;archive_status:string;client_linked:boolean}[];
  teamup?:{version:string;readonly:boolean;recurring:boolean;created_at?:string;updated_at?:string;
    comments_enabled?:boolean;attachment_count?:number;unmanaged_attachments?:boolean;description_has_links?:boolean;
    images?:TeamupImage[];comments?:TeamupComment[]};
};
