import {z} from 'zod';

const numericId=z.string().regex(/^\d{1,40}$/);
const threadId=z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
const cursorValue=z.string().min(1).max(2048);
const contact=z.object({id:numericId,name:z.string().max(200).optional()});
const pendingThread=z.object({id:threadId,contact,after:cursorValue});
export const facebookHistoryCursor=z.object({
  listAfter:cursorValue.nullable(),
  pending:z.array(pendingThread).max(10)
});
export type FacebookHistoryCursor=z.infer<typeof facebookHistoryCursor>;
export type FacebookHistoryAccount={accountId:string;accessToken:string};
type Delivery={
  channel:'facebook';account_id:string;contact_id:string;contact_name?:string;
  provider_id:string;outgoing:boolean;body:string;has_attachment:boolean;sent_at:string;
};

const paging=z.object({next:z.string().optional(),cursors:z.object({after:cursorValue.optional()}).optional()}).optional();
const collection=z.object({data:z.array(z.unknown()).optional()}).optional();
const messages=z.object({data:z.array(z.unknown()),paging});
const threads=z.object({
  data:z.array(z.object({id:threadId,participants:z.object({data:z.array(z.unknown())}).optional(),messages:messages.optional()})),
  paging
});
const graphMessage=z.object({
  id:z.string().min(1).max(512),created_time:z.string(),from:z.object({id:numericId}).optional(),
  message:z.string().optional(),attachments:collection,shares:collection
});
const graphError=z.object({error:z.object({
  code:z.number().optional(),error_subcode:z.number().optional(),message:z.string().optional()
})}).optional();

export class FacebookHistoryError extends Error {
  readonly status:number;
  readonly retryAfter:number;
  constructor(message:string,status:number,retryAfter=0) {
    super(message);
    this.status=status;
    this.retryAfter=retryAfter;
  }
}

function nextCursor(page:z.infer<typeof paging>,current?:string|null) {
  if (!page?.next) return null;
  const next=page.cursors?.after ?? URL.parse(page.next)?.searchParams.get('after');
  if (!next || next===current || !cursorValue.safeParse(next).success) {
    throw new FacebookHistoryError('Meta returned an unusable history cursor. Retry the import.',502);
  }
  return next;
}

function normalize(page:z.infer<typeof messages>,accountId:string,person:z.infer<typeof contact>):Delivery[] {
  return page.data.flatMap(raw=>{
    const parsed=graphMessage.safeParse(raw);
    if(!parsed.success) return [];
    const message=parsed.data;
    const from=message.from?.id;
    const time=Date.parse(message.created_time);
    if (!Number.isFinite(time) || (from!==accountId && from!==person.id)) return [];
    const has_attachment=Boolean(message.attachments?.data?.length || message.shares?.data?.length);
    if (!message.message && !has_attachment) return [];
    return [{channel:'facebook',account_id:accountId,contact_id:person.id,contact_name:person.name,
      provider_id:message.id,outgoing:from===accountId,body:message.message?.slice(0,4096) ?? '',
      has_attachment,sent_at:new Date(time).toISOString()}];
  });
}

const messageFields='id,created_time,from{id},message,attachments,shares';
export async function readFacebookHistoryBatch(account:FacebookHistoryAccount,progress:FacebookHistoryCursor|null,
  version:string,request:typeof fetch=fetch) {
  if (!/^v\d{1,3}\.\d$/.test(version)) throw new FacebookHistoryError('The Meta Graph API version is invalid.',503);
  async function read(path:string,params:Record<string,string>) {
    const url=new URL('https://graph.facebook.com/'+version+'/'+path);
    url.search=new URLSearchParams(params).toString();
    let reply:Response;
    try {
      reply=await request(url,{headers:{Authorization:'Bearer '+account.accessToken},redirect:'error',signal:AbortSignal.timeout(15000)});
    } catch {
      throw new FacebookHistoryError('Meta is temporarily unreachable. Resume the import to retry.',502,3);
    }
    const body:unknown=await reply.json().catch(()=>null);
    if (reply.ok) return body;
    const failure=graphError.safeParse(body).data?.error;
    const code=failure?.code;
    if (reply.status===429 || [4,17,32,613,80006].includes(code ?? 0)) {
      throw new FacebookHistoryError('Meta is limiting history requests. Resume the import in a few minutes.',429,30);
    }
    if (failure?.error_subcode===5258005 || /\bapi access blocked\b/i.test(failure?.message ?? '')) {
      throw new FacebookHistoryError('Meta blocked API access for this app. Check Required actions and Alert Inbox in Meta for Developers before resuming.',403);
    }
    if (code===190 && /\bpermission\(s\) must be granted\b/i.test(failure?.message ?? '')) {
      throw new FacebookHistoryError('Meta denied Page access for this token. Check Required actions and Alert Inbox, then verify the Page’s messaging permissions before resuming.',403);
    }
    if (code===190) throw new FacebookHistoryError('Replace the expired or invalid Facebook Page token and resume the import.',409);
    if ([100,200,230].includes(code ?? 0) || reply.status===403) {
      throw new FacebookHistoryError('Meta denied access to this history. Check Page access and the pages_messaging, pages_manage_metadata, and pages_read_engagement permissions.',403);
    }
    throw new FacebookHistoryError('Meta could not read this history batch. Resume the import to retry.',502,3);
  }

  let listAfter=progress?.listAfter ?? null;
  const deliveries:Delivery[]=[];
  const pending:FacebookHistoryCursor['pending']=[];
  if (progress?.pending.length) {
    const chunk=progress.pending.slice(0,4);
    const loaded=await Promise.all(chunk.map(async thread=>{
      const result=messages.safeParse(await read(thread.id+'/messages',{limit:'50',fields:messageFields,after:thread.after}));
      if (!result.success) throw new FacebookHistoryError('Meta returned an unexpected message history response.',502);
      return {thread,page:result.data};
    }));
    pending.push(...progress.pending.slice(chunk.length));
    for (const {thread,page} of loaded) {
      deliveries.push(...normalize(page,account.accountId,thread.contact));
      const after=nextCursor(page.paging,thread.after);
      if (after) pending.push({...thread,after});
    }
  } else {
    const params={platform:'messenger',limit:'8',fields:'id,participants{id,name},messages.limit(30){'+messageFields+'}'};
    const result=threads.safeParse(await read(account.accountId+'/conversations',listAfter?{...params,after:listAfter}:params));
    if (!result.success) throw new FacebookHistoryError('Meta returned an unexpected conversation history response.',502);
    listAfter=nextCursor(result.data.paging,listAfter);
    for (const thread of result.data.data) {
      const people=(thread.participants?.data ?? []).flatMap(raw=>{
        const parsed=contact.safeParse(raw);
        return parsed.success?[parsed.data]:[];
      });
      const customers=people.filter(person=>person.id!==account.accountId);
      if (customers.length!==1 || !people.some(person=>person.id===account.accountId) || !thread.messages) continue;
      const person=customers[0];
      deliveries.push(...normalize(thread.messages,account.accountId,person));
      const after=nextCursor(thread.messages.paging);
      if(after) pending.push({id:thread.id,contact:person,after});
    }
  }
  return {deliveries,next:pending.length || listAfter ? {listAfter,pending} : null};
}
