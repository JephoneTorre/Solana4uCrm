export const calendarIds=['ceramico','commercial','general','residential','services','technical'] as const;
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
  details:CalendarDetails;baseline:CalendarDetails|null;recurring:boolean;cancelled:boolean;
  sync_status:'Pending'|'Synced'|'Failed';sync_error:string|null;revision:string;
  conflict:{details?:CalendarDetails;version?:string;cancelled?:boolean;partial?:boolean}|null;
};
export type CalendarSyncActivity = {pending:number;running:number;oldest:string;retry_error:string|null};
export type CalendarSnapshot = {connections:CalendarConnection[];events:CalendarEvent[];
  sync_activity?:Record<string,CalendarSyncActivity>;worker_configuration_error?:string};
export type CalendarSearchResult = {id:string;calendar_id:string;calendar_name:string;title:string;start:string};
export type TeamupSubcalendar = {id:number;name:string;color?:string;readonly?:boolean};
export type TeamupImage = {src:string;alt:string};
export type CalendarComment = {id:string;body:string;actor:string;created_at:string};
export type TeamupComment = CalendarComment & {images:TeamupImage[]};
export type CalendarPopup = {
  event:CalendarEvent;connection:CalendarConnection;created_at:string|null;updated_at:string|null;
  history:{id:number;action:string;created_at:string;actor:string|null;previous_start:string|null;current_start:string|null;
    previous_status:string|null;current_status:string|null;changed_fields:string[]}[];
  comments:CalendarComment[];
  files:{id:string;name:string;archive_status:string;client_linked:boolean}[];
  teamup?:{version:string;readonly:boolean;recurring:boolean;created_at?:string;updated_at?:string;
    comments_enabled?:boolean;attachment_count?:number;description_has_links?:boolean;
    images?:TeamupImage[];comments?:TeamupComment[]};
};
