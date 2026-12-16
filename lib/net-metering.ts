import type {Task} from './model';

export const netMeteringStatuses = ['To prepare','Ongoing · OBO','Ongoing · Utility','Pending','Done'] as const;
export const requirementStatuses = ['Needed','Requested','Received'] as const;
export const netMeteringPhases = [
  {id:1,label:'Contract signing',guidance:'Confirm which client documents are needed and request them at signing.'},
  {id:2,label:'Installation team',guidance:'Review missing paperwork before the site visit and collect what the client has ready.'},
  {id:3,label:'Energize and turnover',guidance:'Use the turnover visit to follow up on any papers still with the client.'},
  {id:4,label:'Net metering department',guidance:'Review the handoff, follow up on remaining requirements, and track OBO and utility progress.'}
] as const;

export type NetMeteringPhase = typeof netMeteringPhases[number]['id'];
export type NetMeteringStatus = typeof netMeteringStatuses[number];
export type NetMeteringRequirement = {
  id:string;phase:NetMeteringPhase;label:string;status:typeof requirementStatuses[number];file_id:string|null;
};
export type NetMeteringReminder = {
  task_id:string;phase:NetMeteringPhase;created_at:string;
  task:Pick<Task,'assignee'|'status'|'due_date'|'next_check'>|null;
};
export type NetMeteringApplication = {
  client_id:string;status:NetMeteringStatus;phase:NetMeteringPhase;pending_reason:string;
  utility_activated_at:string|null;final_turnover_at:string|null;
  requirements:NetMeteringRequirement[];reminders:NetMeteringReminder[];
};
