import {createHash,randomUUID} from 'node:crypto';

export const driveFolderMime='application/vnd.google-apps.folder';
const folders=driveFolderMime;
const metadata='id,name,mimeType,parents,driveId,trashed,appProperties,md5Checksum,capabilities(canAddChildren)';
const idPattern=/^[A-Za-z0-9_-]{1,200}$/;

type DriveItem={
  id:string; name:string; mimeType:string; parents?:string[]; driveId?:string; trashed?:boolean;
  appProperties?:Record<string,string>; md5Checksum?:string; capabilities?:{canAddChildren?:boolean};
};
type Photo={id:string; caption:string; mime:string; bytes:number; position:number};
type Mapping={client_folder_id:string; assessments_folder_id:string|null; create_assessments_folder:boolean};
export type DriveJob={
  id:string; visit_id:string; lease_token:string; isb:string; visit_kind:string; engineer_name:string;
  submitted_at:string; description:string; mapping:Mapping|null; photos:Photo[];
  checkpoint:Record<string,string>;
};
export type DriveConfig={
  root:string; sharedDrive?:string; expectedEmail:string;
  clientId:string; clientSecret:string; refreshToken:string;
};
export type DriveQueue={
  claim():Promise<DriveJob|null>;
  checkpoint(job:DriveJob,progress:Record<string,string>,collection?:{id:string;create:boolean}):Promise<boolean>;
  finish(job:DriveJob,state:'Pending'|'Review'|'Archived',detail:string|null):Promise<boolean>;
  photo(job:DriveJob,photo:Photo):Promise<Uint8Array>;
};

export class Review extends Error {}
export class DriveError extends Error {
  readonly status:number;
  constructor(status:number,operation:string) {
    super(`Google Drive ${operation} returned HTTP ${status}.`);
    this.status=status;
  }
}
function driveId(id:string) {
  if (!idPattern.test(id)) throw new Review('A configured or returned Drive ID is invalid.');
  return id;
}

export class AssessmentDrive {
  private token?:string;
  private readonly config:DriveConfig;
  private readonly request:typeof fetch;
  constructor(config:DriveConfig,request:typeof fetch=fetch) {
    this.config=config;
    this.request=request;
  }

  private async accessToken() {
    if (this.token) return this.token;
    const response=await this.request('https://oauth2.googleapis.com/token',{
      method:'POST',signal:AbortSignal.timeout(12000),
      body:new URLSearchParams({grant_type:'refresh_token',client_id:this.config.clientId,
        client_secret:this.config.clientSecret,refresh_token:this.config.refreshToken})
    });
    if (!response.ok) throw new DriveError(response.status,'authorization');
    const {access_token}=await response.json() as {access_token?:string};
    if (!access_token) throw new Error('Google Drive authorization did not return an access token.');
    return this.token=access_token;
  }

  private async call<T>(path:string,params:Record<string,string>,operation:string,init?:RequestInit,upload=false) {
    const url=new URL((upload?'https://www.googleapis.com/upload/drive/v3/':'https://www.googleapis.com/drive/v3/')+path);
    url.search=new URLSearchParams(params).toString();
    const headers=new Headers(init?.headers);
    headers.set('Authorization','Bearer '+await this.accessToken());
    const response=await this.request(url,{...init,headers,signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw new DriveError(response.status,operation);
    return await response.json() as T;
  }

  async get(id:string) {
    try {return await this.call<DriveItem>('files/'+driveId(id),{fields:metadata,supportsAllDrives:'true'},'file lookup');}
    catch(error) {
      if (error instanceof DriveError && error.status===404) return null;
      throw error;
    }
  }

  async preflight() {
    const about=await this.call<{user?:{emailAddress?:string}}>('about',{fields:'user(emailAddress)'},'account lookup');
    const email=about.user?.emailAddress;
    if (email?.toLowerCase()!==this.config.expectedEmail.toLowerCase()) {
      throw new Review('Google authorized a different account from the configured company account.');
    }
    const root=await this.get(this.config.root);
    this.checkFolder(root,null,'company root');
    await this.checkSharing(root!.id);
    return {email,root:root!.id,sharedDrive:root!.driveId ?? null};
  }

  private async checkSharing(id:string) {
    let pageToken:string|undefined;
    do {
      const result=await this.call<{permissions?:{type:string}[];nextPageToken?:string}>('files/'+driveId(id)+'/permissions',
        {supportsAllDrives:'true',fields:'nextPageToken,permissions(type)',...(pageToken?{pageToken}:{})},'permission lookup');
      if (result.permissions?.some(permission=>permission.type==='anyone')) {
        throw new Review('A Drive archive folder allows public link access. Review company permissions.');
      }
      pageToken=result.nextPageToken;
    } while (pageToken);
  }

  private checkFolder(item:DriveItem|null,parent:string|null,label:string) {
    if (!item || item.trashed || item.mimeType!==folders || (item.driveId ?? '')!==(this.config.sharedDrive ?? '') ||
      (parent && !item.parents?.includes(parent))) {
      throw new Review(`Verify the ${label} folder ID and its location under the configured company root.`);
    }
    if (!item.capabilities?.canAddChildren) throw new Review(`The company account cannot add files to the ${label} folder.`);
  }

  async validateFolder(item:DriveItem|null,parent:string,label:string) {
    this.checkFolder(item,parent,label);
    await this.checkSharing(item!.id);
  }

  async collection(parent:string,name='Assessments') {
    const escapedName=name.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
    const result=await this.call<{files:DriveItem[];nextPageToken?:string;incompleteSearch?:boolean}>('files',{
      q:`'${driveId(parent)}' in parents and name = '${escapedName}' and mimeType = '${folders}' and trashed = false`,
      fields:'nextPageToken,incompleteSearch,files('+metadata+')',supportsAllDrives:'true',includeItemsFromAllDrives:'true',
      ...(this.config.sharedDrive?{corpora:'drive',driveId:this.config.sharedDrive}:{corpora:'user'})
    },'folder search');
    if (result.files.length>1 || result.nextPageToken || result.incompleteSearch) {
      throw new Review('The archive folder name is ambiguous. Verify and map its Google Drive ID.');
    }
    return result.files[0] ?? null;
  }

  async allocate() {
    const result=await this.call<{ids:string[]}>('files/generateIds',{count:'1',space:'drive',type:'files'},'ID allocation');
    return driveId(result.ids[0] ?? '');
  }

  private async uploadLarge(item:object,mime:string,bytes:Uint8Array) {
    const url=new URL('https://www.googleapis.com/upload/drive/v3/files');
    url.search=new URLSearchParams({uploadType:'resumable',supportsAllDrives:'true',fields:metadata}).toString();
    const authorization='Bearer '+await this.accessToken();
    const session=await this.request(url,{method:'POST',signal:AbortSignal.timeout(15000),headers:{
      Authorization:authorization,'Content-Type':'application/json',
      'X-Upload-Content-Type':mime,'X-Upload-Content-Length':String(bytes.byteLength)
    },body:JSON.stringify(item)});
    if (!session.ok) throw new DriveError(session.status,'upload setup');
    const location=session.headers.get('location');
    if (!location || new URL(location).origin!==url.origin) throw new Review('Drive returned an unexpected upload location.');
    const result=await this.request(location,{method:'PUT',signal:AbortSignal.timeout(85000),redirect:'error',
      headers:{Authorization:authorization,'Content-Type':mime,'Content-Length':String(bytes.byteLength)},body:new Uint8Array(bytes)});
    if (!result.ok) throw new DriveError(result.status,'upload');
    return await result.json() as DriveItem;
  }

  async ensure(id:string,parent:string,name:string,mime:string,marker:string,bytes?:Uint8Array,property='solana4uAssessment') {
    const validate=(item:DriveItem|null) => {
      if (!item || item.id!==id || item.trashed || item.mimeType!==mime || !item.parents?.includes(parent) ||
        (item.driveId ?? '')!==(this.config.sharedDrive ?? '') || item.appProperties?.[property]!==marker ||
        (bytes && item.md5Checksum!==createHash('md5').update(bytes).digest('hex'))) {
        throw new Review('A reserved Drive item differs from the expected archive item. Inspect it before retrying.');
      }
      return item;
    };
    const existing=await this.get(id);
    if (existing) return validate(existing);
    const item={id,name,mimeType:mime,parents:[parent],appProperties:{[property]:marker}};
    const large=bytes && bytes.byteLength>5_000_000;
    const params:Record<string,string>={fields:metadata,supportsAllDrives:'true'};
    let init:RequestInit={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(item)};
    if (bytes && !large) {
      const boundary=randomUUID();
      const prefix=Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(item)}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`);
      const suffix=Buffer.from(`\r\n--${boundary}--\r\n`);
      init={method:'POST',headers:{'Content-Type':`multipart/related; boundary=${boundary}`},
        body:new Uint8Array(Buffer.concat([prefix,bytes,suffix]))};
      params.uploadType='multipart';
    }
    try {return validate(large ? await this.uploadLarge(item,mime,bytes) :
      await this.call<DriveItem>('files',params,'creation',init,!!bytes));}
    catch(error) {
      if (error instanceof DriveError && error.status===409) {
        const received=await this.get(id);
        if (!received) throw new Error('The Drive item is temporarily unavailable after creation.');
        return validate(received);
      }
      throw error;
    }
  }

  get root() {return this.config.root;}
}

const extensions:Record<string,string>={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/heic':'heic','image/heif':'heif'};
export const photoName=(photo:Pick<Photo,'position'|'mime'>)=>`Photo ${String(photo.position).padStart(2,'0')}.${extensions[photo.mime]}`;

export async function archiveAssessment(queue:DriveQueue,drive:AssessmentDrive) {
  const job=await queue.claim();
  if (!job) return 0;

  const persist=async (progress:Record<string,string>,collection?:{id:string;create:boolean})=>{
    if (!await queue.checkpoint(job,progress,collection)) throw new Error('The archive lease expired.');
  };
  const ensure=async (key:string,parent:string,name:string,mime:string,bytes?:Uint8Array)=>{
    let id=job.checkpoint[key];
    if (!id) {
      id=await drive.allocate();
      await persist({[key]:id});
    }
    return drive.ensure(id,parent,name,mime,job.id+'/'+key,bytes);
  };

  try {
    if (!job.mapping) throw new Review('Map this ISB to its verified company Drive client folder, then retry.');
    const mapping=job.mapping;
    const parent=driveId(mapping.client_folder_id);
    if (job.checkpoint.client && job.checkpoint.client!==parent) {
      throw new Review('The client Drive mapping differs from the original archive destination.');
    }
    await drive.preflight();
    await drive.validateFolder(await drive.get(parent),drive.root,'mapped ISB client');
    let collection=mapping.assessments_folder_id;
    let create=mapping.create_assessments_folder;
    if (!collection) {
      const existing=await drive.collection(parent);
      if (existing) await drive.validateFolder(existing,parent,'Assessments');
      collection=existing?.id ?? await drive.allocate();
      create=!existing;
      await persist({}, {id:collection,create});
    }
    const collectionMarker=parent+'/collection';
    const existingCollection=await drive.get(collection);
    if (create && !existingCollection && await drive.collection(parent)) {
      throw new Review('An Assessments folder appeared during setup. Verify and map its Drive ID before retrying.');
    }
    const collectionItem=create
      ? await drive.ensure(collection,parent,'Assessments',folders,collectionMarker)
      : existingCollection;
    await drive.validateFolder(collectionItem,parent,'Assessments');
    if (job.checkpoint.collection && job.checkpoint.collection!==collection) {
      throw new Review('The Assessments folder mapping differs from the original archive destination.');
    }
    if (create) await persist({}, {id:collection,create:false});
    await persist({client:parent,collection});
    const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'})
      .format(new Date(job.submitted_at));
    const submission=await ensure('submission',collection,`${day} - ${job.visit_kind} - ${job.id}`,folders);
    await drive.validateFolder(submission,collection,'submission');
    const manifest=[
      `Client ID: ${job.isb}`,`Visit ID: ${job.visit_id}`,`Engineer: ${job.engineer_name}`,
      `Submitted: ${new Date(job.submitted_at).toISOString()}`,'',job.description,'','Photo captions',
      ...job.photos.map(photo=>`${photoName(photo)}: ${photo.caption}`),''
    ].join('\n');
    for (const photo of job.photos) {
      const bytes=await queue.photo(job,photo);
      if (bytes.byteLength!==photo.bytes) throw new Review('A private assessment photo has a different size from its submission.');
      await ensure(photo.id,submission.id,photoName(photo),photo.mime,bytes);
    }
    await ensure('manifest',submission.id,'Assessment.txt','text/plain',Buffer.from(manifest));
    if (!await queue.finish(job,'Archived',null)) throw new Error('The archive lease expired.');
  } catch(error) {
    const detail=error instanceof Review || error instanceof DriveError ? error.message : 'The archive was interrupted. The worker will retry.';
    await queue.finish(job,error instanceof Review?'Review':'Pending',detail);
  }
  return 1;
}
