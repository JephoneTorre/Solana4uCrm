import {createHmac} from 'node:crypto';
import {z} from 'zod';
import {HttpError,demo,liveAdmin,rpc,safeEqual,type EmployeeSession} from './server';
import {canManageConversations,metaChannels,metaPageSize,metaReplyLimit,type MetaChannel,type MetaMessage,type MetaReplyStatus,type MetaThread} from './meta-conversations-model';
import {FacebookHistoryError,facebookHistoryCursor,readFacebookHistoryBatch,type FacebookHistoryCursor} from './facebook-history';
import {FacebookAttachmentError,facebookAttachmentSummary,listFacebookAttachments,serveFacebookAttachment} from './facebook-attachments';

const channelSchema=z.enum(metaChannels);
const accountId=z.string().regex(/^\d{1,40}$/);
const configuration=z.array(z.object({
  channel:channelSchema,accountId,accessToken:z.string().min(1),appSecret:z.string().min(1),verifyToken:z.string().min(1)
})).max(50);
type Account=z.infer<typeof configuration>[number];
function accounts():Account[] {
  if (demo()) return [];
  const raw=process.env.META_MESSAGING_ACCOUNTS;
  if (!raw) return [];
  try {
    const entries=configuration.parse(JSON.parse(raw));
    if (new Set(entries.map(entry=>entry.channel+':'+entry.accountId)).size===entries.length) return entries;
  } catch {}
  throw new HttpError(503,'Meta messaging accounts are misconfigured.');
}

type Delivery = {
  channel:MetaChannel;account_id:string;contact_id:string;contact_name?:string;provider_id:string;
  body:string;has_attachment:boolean;outgoing:boolean;sent_at:string
};
const person=z.object({id:accountId});
const socialEvent=z.object({
  sender:person,recipient:person,timestamp:z.number().int().min(1).max(8640000000000000),
  message:z.object({mid:z.string().min(1).max(512),text:z.string().optional(),is_echo:z.boolean().optional(),
    is_deleted:z.boolean().optional(),attachments:z.array(z.unknown()).optional()})
});
const whatsAppValue=z.object({
  metadata:z.object({phone_number_id:accountId}),
  contacts:z.array(z.object({wa_id:accountId,profile:z.object({name:z.string()}).optional()})).optional(),
  messages:z.array(z.object({from:accountId,id:z.string().min(1).max(512),timestamp:z.string().regex(/^\d{1,12}$/),
    type:z.string(),text:z.object({body:z.string()}).optional()}))
});
const webhookBody=z.object({object:z.string(),entry:z.array(z.object({
  id:accountId,messaging:z.array(z.unknown()).optional(),changes:z.array(z.object({field:z.string(),value:z.unknown()})).optional()
}))});
const objects:Record<MetaChannel,string>={facebook:'page',instagram:'instagram',whatsapp:'whatsapp_business_account'};

function deliveries(payload:unknown,channel:MetaChannel,authorizedIds:Set<string>):Delivery[] {
  const event=webhookBody.parse(payload);
  if(event.object!==objects[channel]) throw new HttpError(400,'Unexpected Meta webhook channel.');
  if(channel==='whatsapp') return event.entry.flatMap(entry=>(entry.changes ?? []).flatMap(change=>{
    if (change.field!=='messages') return [];
    const result=whatsAppValue.safeParse(change.value);
    if (!result.success || !authorizedIds.has(result.data.metadata.phone_number_id)) return [];
    const {metadata,contacts,messages}=result.data;
    return messages.map(message=>({
      channel,account_id:metadata.phone_number_id,contact_id:message.from,
      contact_name:contacts?.find(contact=>contact.wa_id===message.from)?.profile?.name.slice(0,200),
      provider_id:message.id,body:message.text?.body.slice(0,4096) ?? '',
      has_attachment:message.type!=='text',outgoing:false,sent_at:new Date(Number(message.timestamp)*1000).toISOString()
    }));
  }));
  return event.entry.flatMap(entry=>{
    if (!authorizedIds.has(entry.id)) return [];
    const items=[...(entry.messaging ?? []),...(entry.changes ?? []).filter(change=>change.field==='messages').map(change=>change.value)];
    return items.flatMap(value=>{
      const result=socialEvent.safeParse(value);
      if (!result.success) return [];
      const {sender,recipient,timestamp,message}=result.data;
      const outgoing=sender.id===entry.id || message.is_echo===true;
      if (message.is_deleted || (outgoing ? sender.id : recipient.id)!==entry.id) return [];
      const has_attachment=!!message.attachments?.length;
      const text=message.text?.slice(0,4096) ?? '';
      if (!text && !has_attachment) return [];
      return [{channel,account_id:entry.id,contact_id:outgoing?recipient.id:sender.id,provider_id:message.mid,
        outgoing,body:text,has_attachment,sent_at:new Date(timestamp).toISOString()}];
    });
  });
}

export async function metaWebhook(req:Request,requestedChannel:string) {
  const channel=channelSchema.parse(requestedChannel);
  const candidates=accounts().filter(entry=>entry.channel===channel);
  if (!candidates.length) throw new HttpError(404,'Meta channel is unavailable.');
  if (req.method==='GET') {
    const query=new URL(req.url).searchParams;
    const token=query.get('hub.verify_token') ?? '';
    const challenge=query.get('hub.challenge') ?? '';
    if (query.get('hub.mode')!=='subscribe' || !/^\d{1,100}$/.test(challenge) ||
      !candidates.some(entry=>safeEqual(token,entry.verifyToken))) throw new HttpError(403,'Webhook verification failed.');
    return new Response(challenge,{headers:{'Content-Type':'text/plain','Cache-Control':'no-store'}});
  }
  const limit=1024*1024;
  if (Number(req.headers.get('content-length'))>limit || !req.body) throw new HttpError(413,'Meta webhook exceeds the size limit.');
  const reader=req.body.getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  for (;;) {
    const {value,done}=await reader.read();
    if (done) break;
    size+=value.byteLength;
    if (size>limit) {await reader.cancel();throw new HttpError(413,'Meta webhook exceeds the size limit.');}
    chunks.push(value);
  }
  const bytes=Buffer.concat(chunks,size);
  const signature=req.headers.get('x-hub-signature-256') ?? '';
  const authorizedIds=new Set(candidates.filter(entry=>safeEqual(signature,
    'sha256='+createHmac('sha256',entry.appSecret).update(bytes).digest('hex'))).map(entry=>entry.accountId));
  if (!authorizedIds.size) throw new HttpError(403,'Invalid Meta webhook signature.');
  let parsed:unknown;
  try {parsed=JSON.parse(bytes.toString('utf8'));} catch {throw new HttpError(400,'Expected a JSON webhook.');}
  const items=deliveries(parsed,channel,authorizedIds);
  if (items.length) await rpc('meta_ingest',{deliveries:items});
  return new Response('OK');
}

const uuid=z.uuid();
export async function metaAttachmentRequest(req:Request,id:string,attachmentId:string|undefined,session:EmployeeSession) {
  if (!canManageConversations(session.employee)) throw new HttpError(403,'Conversation access required.');
  const messageId=uuid.parse(id);
  if (demo()) {
    if (attachmentId) throw new HttpError(404,'No Facebook file is available in the demo.');
    return Response.json({items:[]},{headers:{'Cache-Control':'private, no-store'}});
  }
  const {data,error}=await liveAdmin().from('meta_messages')
    .select('provider_id,meta_threads!inner(account_id,channel)')
    .eq('id',messageId).eq('has_attachment',true).eq('meta_threads.channel','facebook').maybeSingle();
  if (error) throw error;
  const stored=z.object({provider_id:z.string(),meta_threads:z.object({account_id:accountId})}).safeParse(data);
  if (!stored.success) throw new HttpError(404,'Facebook attachment unavailable.');
  const account=accounts().find(entry=>entry.channel==='facebook' && entry.accountId===stored.data.meta_threads.account_id);
  if (!account) throw new HttpError(404,'This Facebook Page is no longer configured.');
  try {
    const files=await listFacebookAttachments(stored.data.provider_id,account.accessToken,process.env.META_GRAPH_VERSION || 'v27.0');
    if (!attachmentId) return Response.json({items:files.map(facebookAttachmentSummary)},{headers:{'Cache-Control':'private, no-store'}});
    const file=files.find(item=>item.id===attachmentId);
    if (!file) throw new HttpError(404,'Facebook attachment unavailable.');
    const params=new URL(req.url).searchParams;
    return await serveFacebookAttachment(file,{preview:params.get('preview')==='1',
      download:params.get('download')==='1',range:req.headers.get('range')});
  } catch (error) {
    if (error instanceof FacebookAttachmentError) throw new HttpError(error.status,error.message);
    throw error;
  }
}
const actionSchema=z.discriminatedUnion('op',[
  z.object({op:z.literal('read'),id:uuid,seen_at:z.iso.datetime({offset:true})}),
  z.object({op:z.literal('assign'),id:uuid,selection:uuid.nullable()}),
  z.object({op:z.literal('link'),id:uuid,selection:uuid.nullable()}),
  z.object({op:z.literal('reply'),id:uuid,request_id:uuid,text:z.string().trim().min(1).max(metaReplyLimit)}),
  z.object({op:z.literal('import_facebook_history'),account_id:accountId,cursor:z.string().min(1).max(50000).nullable()})
]);
const sentSchema=z.object({message_id:z.string().min(1).max(512)});
const whatsappSent=z.object({messages:z.array(z.object({id:z.string().min(1).max(512)})).min(1)});

async function sendReply(account:Account,contact:string,text:string) {
  const version=process.env.META_GRAPH_VERSION || 'v27.0';
  if (!/^v\d{1,3}\.\d$/.test(version)) throw new HttpError(503,'The Meta Graph API version is invalid.');
  const host=account.channel==='instagram'?'graph.instagram.com':'graph.facebook.com';
  const body=account.channel==='whatsapp'
    ? {messaging_product:'whatsapp',recipient_type:'individual',to:contact,type:'text',text:{body:text}}
    : {recipient:{id:contact},message:{text},...(account.channel==='facebook'?{messaging_type:'RESPONSE'}:{})};
  const response=await fetch('https://'+host+'/'+version+'/'+account.accountId+'/messages',{
    method:'POST',headers:{Authorization:'Bearer '+account.accessToken,'Content-Type':'application/json'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'error'
  });
  if (!response.ok) return {status:response.status>=500?'unconfirmed':'failed'} as const;
  const result:unknown=await response.json();
  const id=account.channel==='whatsapp'?whatsappSent.parse(result).messages[0].id:sentSchema.parse(result).message_id;
  return {status:'sent',id} as const;
}

export async function metaConversationRequest(req:Request,readBody:()=>Promise<unknown>,session:EmployeeSession) {
  if (!canManageConversations(session.employee)) throw new HttpError(403,'Conversation access required.');
  const configured=accounts();
  if (req.method==='GET') {
    const params=new URL(req.url).searchParams;
    const target=params.has('thread')?uuid.parse(params.get('thread')):null;
    const start_at=z.coerce.number().int().min(0).max(100000).parse(params.get('offset') ?? 0);
    const channel_filter=params.has('channel')?channelSchema.parse(params.get('channel')):null;
    const search_text=z.string().trim().max(120).parse(params.get('q') ?? '');
    const items=await rpc<(MetaThread|MetaMessage)[]>('meta_conversations',{target,start_at,channel_filter,search_text},session);
    return {items:items.slice(0,metaPageSize),more:items.length>metaPageSize,
      connected:demo()?metaChannels:[...new Set(configured.map(entry=>entry.channel))],
      facebookImportPages:!target && session.employee.role==='Admin'
        ? configured.filter(account=>account.channel==='facebook').map(account=>account.accountId) : undefined};
  }
  const action=actionSchema.parse(await readBody());
  if (action.op==='import_facebook_history') {
    if (session.employee.role!=='Admin') throw new HttpError(403,'Administrator access required to import history.');
    const account=configured.find(item=>item.channel==='facebook' && item.accountId===action.account_id);
    if (!account) throw new HttpError(409,'Select a configured Facebook Page.');
    const sign=(value:string)=>createHmac('sha256',account.appSecret)
      .update(JSON.stringify(['facebook-history',account.accountId,session.employee.id,value])).digest('base64url');
    let progress:FacebookHistoryCursor|null=null;
    if (action.cursor) {
      const [value,signature,...rest]=action.cursor.split('.');
      if (!signature || rest.length || !safeEqual(signature,sign(value))) throw new HttpError(422,'Start a new history import for this Page.');
      progress=facebookHistoryCursor.parse(JSON.parse(Buffer.from(value,'base64url').toString('utf8')));
    }
    try {
      const {deliveries,next}=await readFacebookHistoryBatch(account,progress,process.env.META_GRAPH_VERSION || 'v27.0');
      if (deliveries.length) await rpc('meta_ingest',{deliveries});
      const encoded=next?Buffer.from(JSON.stringify(next)).toString('base64url'):null;
      return {processed:deliveries.length,cursor:encoded?encoded+'.'+sign(encoded):null};
    } catch (error) {
      if (error instanceof FacebookHistoryError) throw new HttpError(error.status,error.message);
      throw error;
    }
  }
  if (action.op!=='reply') {
    await rpc('meta_update_thread',{target:action.id,op:action.op,seen_at:'seen_at' in action?action.seen_at:null,
      selection:'selection' in action?action.selection:null},session);
    return {};
  }
  type Reservation = {status:MetaReplyStatus}|{status:'ready';channel:MetaChannel;account_id:string;contact_id:string};
  const reservation=await rpc<Reservation>('meta_reserve_reply',{target:action.id,request_id:action.request_id,reply_text:action.text},session);
  if (reservation.status!=='ready') return {status:reservation.status};
  const account=configured.find(entry=>entry.channel===reservation.channel && entry.accountId===reservation.account_id);
  let result:{status:MetaReplyStatus;id?:string};
  try {
    result=demo()?{status:'sent',id:'demo:'+action.request_id}:account?await sendReply(account,reservation.contact_id,action.text):{status:'failed'};
  } catch {
    result={status:'unconfirmed'};
  }
  await rpc('meta_finish_reply',{request_id:action.request_id,outcome:result.status,message_id:result.id ?? null});
  return {status:result.status};
}
