import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {calendarIds,maxDescriptionImageBytes,maxDescriptionImages} from './calendar-model';
import {demo,env,HttpError,safeEqual} from './server';

const imageTypes=['image/png','image/jpeg','image/gif','image/webp'] as const;
const extensions:Record<typeof imageTypes[number],string>={'image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp'};
const imageType=z.enum(imageTypes);
const tempPath=z.string().regex(/^temp\/[^/\\\u0000-\u001f]{1,300}$/).refine(path=>!/[?#]/.test(path));
export const isDescriptionImageName=(name:string)=>/^crm-description-[0-9a-f-]{36}\.(?:png|jpg|gif|webp)$/.test(name);
const uploadedImage=z.object({
  name:z.string().refine(isDescriptionImageName),size:z.number().int().positive().max(maxDescriptionImageBytes),
  mimetype:imageType,path:tempPath
});
export type DescriptionImageUpload=z.infer<typeof uploadedImage>;
export const descriptionUploads=z.array(uploadedImage).max(maxDescriptionImages);
export const copiedDescriptionUploads=z.array(uploadedImage);
const binding=z.object({employee:z.uuid(),calendar:z.enum(calendarIds),draft:z.uuid()});
type UploadBinding=z.infer<typeof binding>;
const claimsSchema=binding.extend({expires:z.number().int(),image:uploadedImage});
const demoSecret=randomBytes(32).toString('hex');
const signature=(payload:string)=>createHmac('sha256',demo()?demoSecret:env('CRM_WORKER_TOKEN'))
  .update('teamup-description-image:'+payload).digest('base64url');

export function signDescriptionUpload(image:DescriptionImageUpload,scope:UploadBinding) {
  const expires=Date.now()+30*60_000;
  const payload=Buffer.from(JSON.stringify({...scope,image,expires})).toString('base64url');
  return {token:payload+'.'+signature(payload),expires};
}

export function readDescriptionUpload(token:string,scope:UploadBinding) {
  const [payload,mac,extra]=token.split('.');
  if (!payload || !mac || extra!==undefined || !safeEqual(signature(payload),mac)) {
    throw new HttpError(422,'Paste the description image again before saving.');
  }
  const claims=claimsSchema.safeParse(JSON.parse(Buffer.from(payload,'base64url').toString('utf8')));
  if (!claims.success || claims.data.expires<Date.now() || claims.data.employee!==scope.employee ||
    claims.data.calendar!==scope.calendar || claims.data.draft!==scope.draft) {
    throw new HttpError(422,'The description image expired or belongs to another event draft. Paste it again.');
  }
  return claims.data.image;
}

export function descriptionImageUrl(image:DescriptionImageUpload) {
  return 'https://files.teamup.com/attachments/temp/'+encodeURIComponent(image.path.slice(5));
}

export async function readDescriptionImage(req:Pick<Request,'headers'|'body'>) {
  const type=imageType.safeParse(req.headers.get('content-type'));
  if (!type.success) throw new HttpError(415,'Paste a PNG, JPEG, GIF or WebP image.');
  if (Number(req.headers.get('content-length'))>maxDescriptionImageBytes) throw new HttpError(413,'Each description image must be 10 MB or smaller.');
  const reader=req.body?.getReader();
  if (!reader) throw new HttpError(400,'The image is empty.');
  const chunks:Uint8Array[]=[];
  let size=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();
      if (done) break;
      size+=value.byteLength;
      if (size>maxDescriptionImageBytes) {
        await reader.cancel();
        throw new HttpError(413,'Each description image must be 10 MB or smaller.');
      }
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  const bytes=Buffer.concat(chunks,size);
  const detected=bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'image/png':
    bytes.subarray(0,3).toString('hex')==='ffd8ff'?'image/jpeg':
    /^GIF8[79]a$/.test(bytes.subarray(0,6).toString('ascii'))?'image/gif':
    bytes.subarray(0,4).toString('ascii')==='RIFF' && bytes.subarray(8,12).toString('ascii')==='WEBP'?'image/webp':undefined;
  if (detected!==type.data) throw new HttpError(415,'The pasted file does not match its image format.');
  return {bytes,mimetype:type.data,name:'crm-description-'+randomUUID()+'.'+extensions[type.data]};
}

export async function uploadNativeDescriptionImage(location:string,source:Awaited<ReturnType<typeof readDescriptionImage>>) {
  const url=URL.parse(location);
  if (!url || url.protocol!=='https:' || url.port || url.username || url.password ||
    !['www.filestackapi.com','upload.filestackapi.com','cdn.filestackcontent.com'].includes(url.hostname)) {
    throw new HttpError(502,'Teamup did not provide a supported image upload destination.');
  }
  const result=await fetch(url,{method:'POST',headers:{'Content-Type':source.mimetype},body:new Uint8Array(source.bytes),
    redirect:'error',signal:AbortSignal.timeout(30000),cache:'no-store'}).catch(()=>null);
  if (!result?.ok) throw new HttpError(502,'Teamup could not upload the description image. Try again.');
  const response=z.object({key:tempPath,size:z.number().int(),type:imageType}).safeParse(await result.json().catch(()=>null));
  if (!response.success || response.data.size!==source.bytes.length || response.data.type!==source.mimetype) {
    throw new HttpError(502,'Teamup did not confirm the uploaded description image.');
  }
  return {name:source.name,mimetype:source.mimetype,size:source.bytes.length,path:response.data.key};
}
