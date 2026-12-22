import {z} from 'zod';

const maxFileBytes=50*1024*1024;
const inlineTypes=new Set([
  'image/jpeg','image/png','image/gif','image/webp','image/avif',
  'video/mp4','video/webm','audio/mpeg','audio/mp4','audio/ogg','audio/wav','audio/webm'
]);
const mediaData=z.object({url:z.string().optional(),preview_url:z.string().optional()}).optional();
const attachment=z.object({
  id:z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),name:z.string().optional(),
  mime_type:z.string().optional(),size:z.number().nonnegative().optional(),
  file_url:z.string().optional(),image_data:mediaData,video_data:mediaData
});
const graphAttachments=z.object({attachments:z.object({data:z.array(z.unknown())}).optional()});

export type FacebookAttachmentSummary={id:string;name:string;kind:'image'|'video'|'audio'|'file';size?:number};
type FacebookAttachment=FacebookAttachmentSummary & {url:URL;preview?:URL};

export class FacebookAttachmentError extends Error {
  readonly status:number;
  constructor(status:number,message:string) {
    super(message);
    this.status=status;
  }
}

function mediaUrl(value?:string) {
  const url=value && URL.parse(value);
  if (!url || url.protocol!=='https:' || url.port || url.username || url.password) return;
  const allowed=['fbcdn.net','fbsbx.com'].some(domain=>url.hostname===domain || url.hostname.endsWith('.'+domain));
  return allowed?url:undefined;
}

export async function listFacebookAttachments(messageId:string,accessToken:string,version:string,request:typeof fetch=fetch) {
  if (!/^v\d{1,3}\.\d$/.test(version)) throw new FacebookAttachmentError(503,'The Meta Graph API version is invalid.');
  const path=new URL('https://graph.facebook.com/'+version+'/'+encodeURIComponent(messageId));
  path.searchParams.set('fields','attachments');
  const response=await request(path,{headers:{Authorization:'Bearer '+accessToken},redirect:'error',signal:AbortSignal.timeout(9000)})
    .catch(()=>{throw new FacebookAttachmentError(502,'Facebook is temporarily unreachable.');});
  if (!response.ok) throw new FacebookAttachmentError(response.status>=500?502:404,'Facebook could not provide this attachment.');
  const result=graphAttachments.safeParse(await response.json().catch(()=>null));
  if (!result.success) throw new FacebookAttachmentError(502,'Facebook returned an unexpected attachment response.');
  const records=(result.data.attachments?.data ?? []).slice(0,30);
  return records.flatMap((record,index):FacebookAttachment[]=>{
    const item=attachment.safeParse(record);
    if (!item.success) return [];
    const entry=item.data;
    const url=mediaUrl(entry.image_data?.url ?? entry.video_data?.url ?? entry.file_url);
    if (!url) return [];
    const mime=entry.mime_type?.toLowerCase() ?? '';
    const kind=entry.image_data?'image':entry.video_data?'video':mime.startsWith('audio/')?'audio':mime.startsWith('image/')?'image':'file';
    return [{id:entry.id,name:entry.name?.trim().slice(0,180) || 'Facebook attachment '+(index+1),
      kind,size:entry.size,url,preview:mediaUrl(entry.image_data?.preview_url)}];
  });
}

export function facebookAttachmentSummary({id,name,kind,size}:FacebookAttachment):FacebookAttachmentSummary {
  return {id,name,kind,size};
}

export async function serveFacebookAttachment(file:FacebookAttachment,options:{preview:boolean;download:boolean;range:string|null},
  request:typeof fetch=fetch) {
  if (!options.preview && file.size && file.size>maxFileBytes) throw new FacebookAttachmentError(413,'This attachment is larger than 50 MB. Open it in Facebook.');
  let url=options.preview?file.preview ?? file.url:file.url;
  const range=options.range && /^bytes=\d+-\d*$/.test(options.range) && (file.kind==='audio' || file.kind==='video')
    ? options.range : null;
  const signal=AbortSignal.timeout(30000);
  for (let hop=0;hop<4;hop++) {
    const upstream=await request(url,{headers:range?{Range:range}:{},redirect:'manual',signal})
      .catch(()=>{throw new FacebookAttachmentError(502,'The Facebook attachment could not be downloaded.');});
    if ([301,302,303,307,308].includes(upstream.status)) {
      await upstream.body?.cancel();
      const location=upstream.headers.get('location');
      const next=location && URL.parse(location,url);
      const validated=next?mediaUrl(next.href):undefined;
      if (!validated) break;
      url=validated;
      continue;
    }
    if (!upstream.ok || !upstream.body) {
      await upstream.body?.cancel();
      throw new FacebookAttachmentError(upstream.status===416?416:404,'This file is unavailable from Facebook.');
    }
    const length=upstream.headers.get('content-length');
    const contentRange=upstream.headers.get('content-range');
    const total=contentRange?.match(/\/(\d+)$/)?.[1];
    if (Number(length)>maxFileBytes || Number(total)>maxFileBytes) {
      await upstream.body.cancel();
      throw new FacebookAttachmentError(413,'This attachment is larger than 50 MB. Open it in Facebook.');
    }
    const mime=upstream.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
    const inline=!options.download && inlineTypes.has(mime);
    const safeName=file.name.replace(/[\/\\\x00-\x1f\x7f]/g,'_').toWellFormed();
    const headers=new Headers({
      'Content-Type':inline ? mime : 'application/octet-stream',
      'Content-Disposition':(inline?'inline':'attachment')+"; filename*=UTF-8''"+
        encodeURIComponent(safeName).replace(/['()*]/g,letter=>'%'+letter.charCodeAt(0).toString(16)),
      'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store',
      'Content-Security-Policy':"sandbox; default-src 'none'"
    });
    if (contentRange) headers.set('Content-Range',contentRange);
    if (length && /^\d+$/.test(length) && !upstream.headers.has('content-encoding')) headers.set('Content-Length',length);
    if (file.kind==='audio' || file.kind==='video') headers.set('Accept-Ranges','bytes');
    let received=0;
    const body=upstream.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
      transform(chunk,controller) {
        received+=chunk.byteLength;
        if (received>maxFileBytes) controller.error(new Error('Attachment exceeds the size limit.'));
        else controller.enqueue(chunk);
      }
    }));
    return new Response(body,{status:upstream.status,headers});
  }
  throw new FacebookAttachmentError(404,'This file is unavailable from Facebook.');
}
