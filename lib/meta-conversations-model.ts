import type {Employee} from './model';

export const metaChannels = ['facebook','instagram','whatsapp'] as const;
export type MetaChannel = typeof metaChannels[number];
export const metaChannelNames:Record<MetaChannel,string> = {facebook:'Facebook',instagram:'Instagram',whatsapp:'WhatsApp'};
export const metaPageSize = 30;
export const metaReplyLimit = 1000;

export function canManageConversations(employee:Employee) {
  return employee.active && (employee.role==='Admin' || employee.team==='Marketing');
}

export type MetaThread = {
  id:string;channel:MetaChannel;account_id:string;contact_id:string;contact_name:string|null;
  client_id:string|null;client_name:string|null;assignee:string|null;last_message_at:string;
  last_inbound_at:string|null;preview:string;unread:boolean
};
export type MetaMessage = {id:string;outgoing:boolean;body:string;has_attachment:boolean;sent_at:string};
export type MetaPage<T> = {items:T[];more:boolean;connected:MetaChannel[];facebookImportPages?:string[]};
export type FacebookHistoryBatch = {processed:number;cursor:string|null};
export type MetaReplyStatus = 'sending'|'sent'|'failed'|'unconfirmed';
