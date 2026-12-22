'use client';
import {useRef,useState,type FormEvent,type ReactNode} from 'react';
import {Paperclip,Sparkles} from 'lucide-react';
import type {DirectoryCard} from '../lib/client-directory';
import {draftFields,demoMessage,emptyDraft,localVisit,sources,roles,employeeTeams,taskStatuses,proposalStatuses,visitKinds,
  type Calendar,type Draft,type Client,type ClientFile,type Employee,type EmployeeTeam,type Inquiry,type Proposal,type Task,type Visit} from '../lib/model';

export class ApiError extends Error {
  constructor(message:string,readonly status:number) {super(message);}
}
export async function api<T = Record<string,unknown>>(url:string,input?:unknown):Promise<T> {
  const response = await fetch('/api/'+url,input===undefined ? {cache:'no-store'} : {
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)
  });
  const result = await response.json().catch(()=>null);
  if (!response.ok || !result) throw new ApiError(result?.error || 'The request failed. Try again.',response.status);
  return result;
}
export const write = (input:unknown) => api('write',input);
export function Field({title,children,wide=false,hint}:Readonly<{title:string;children:ReactNode;wide?:boolean;hint?:string}>) {
  return <label className={'field'+(wide?' wide':'')}><span>{title}{hint && <span className="field-status"> · {hint}</span>}</span>{children}</label>;
}
export function RecordForm({children,submit,label='Save changes',pendingLabel='Saving…',disabled=false,secondaryLabel}:Readonly<{
  children:ReactNode;submit:(values:FormData)=>Promise<unknown>;label?:string;pendingLabel?:string;disabled?:boolean;secondaryLabel?:string;
}>) {
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget,(event.nativeEvent as SubmitEvent).submitter);
    setBusy(true);setError('');
    try {await submit(values);} catch (issue) {setError((issue as Error).message);} finally {setBusy(false);}
  }
  return <form className="form-grid" onSubmit={save}>
    {children}
    {!!error && <p className="error wide" role="alert">{error}</p>}
    <div className="wide actions"><button className="primary" type="submit" disabled={busy || disabled}>{busy?pendingLabel:label}</button>
      {secondaryLabel && <button type="submit" name="tentative" value="yes" disabled={busy || disabled}>{secondaryLabel}</button>}</div>
  </form>;
}
const string = (form:FormData,key:string) => String(form.get(key) ?? '');
const optional = (form:FormData,key:string) => string(form,key) || null;
const options = (values:readonly string[]) => values.map(value=><option key={value}>{value}</option>);
function People({name,employees,selected,blank='Select employee',required=false}:{name:string;employees:Employee[];selected?:string|null;blank?:string;required?:boolean}) {
  return <select name={name} required={required} defaultValue={selected ?? ''}><option value="">{blank}</option>
    {employees.filter(person=>person.active || person.id===selected).map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
  </select>;
}
type InquiryResult = {id:string;client_id:string|null};
export type UploadProgress = {id:string;uploadUrl:string;headers?:Record<string,string>;uploaded?:boolean;done?:boolean};
type UploadTarget = {op:'file_prepare';client_id:string}|{op:'inquiry_file_prepare';inquiry_id:string}|{op:'calendar_event_file_prepare';event_id:string};
export function validateFile(file:File) {
  if (!file.size) throw new Error('Choose a file with content.');
  if (file.size>26214400) throw new Error('Choose files up to 25 MB each.');
}
export async function uploadFile(file:File,target:UploadTarget,existing:UploadProgress|undefined,remember:(value:UploadProgress)=>void) {
  validateFile(file);
  let upload=existing;
  if (upload?.done) return;
  if (upload) {
    try {
      await api('files/'+upload.id+'/complete',{});
      remember({...upload,done:true});
      return;
    } catch(error) {
      if (upload.uploaded || !(error instanceof ApiError) || error.status!==404) throw error;
    }
  } else {
    upload=await api<UploadProgress>('write',{...target,name:file.name,size_bytes:file.size});
    remember(upload);
  }
  const response=await fetch(upload.uploadUrl,{method:'POST',headers:{...upload.headers,'Content-Type':file.type||'application/octet-stream'},body:file});
  if (!response.ok) throw new Error('Could not upload '+file.name+'. Check your connection and try again.');
  remember({...upload,uploaded:true});
  await api('files/'+upload.id+'/complete',{});
  remember({...upload,uploaded:true,done:true});
}

const inquiryNameKey = (value:string) => value.trim().replace(/\s+/g,' ').toLowerCase();
const inquiryIdKey = (value:string) => value.trim().toLowerCase().replace(/^(isb|asb)[ _-]+(?=[0-9]+$)/,'$1-');

export type IntakeSeed = {source:Inquiry['source'];name:string;raw:string};
export function IntakeForm({clients,directoryCards,inquiries,review,seed,demo,files,onSave}:Readonly<{
  clients:Client[];directoryCards?:DirectoryCard[];inquiries:Inquiry[];review?:Inquiry;seed?:IntakeSeed;demo:boolean;files:ClientFile[];onSave:(result:InquiryResult)=>Promise<void>;
}>) {
  const [source,setSource] = useState<Inquiry['source']>(review?.source ?? seed?.source ?? 'Messenger');
  const [raw,setRaw] = useState(review?.raw_text ?? seed?.raw ?? '');
  const [draft,setDraft] = useState<Draft>(review?.draft ?? {...emptyDraft,name:seed?.name ?? ''});
  const messaging=source==='Messenger' || source==='Instagram' || source==='WhatsApp';
  const [isb,setIsb] = useState('');
  const [extracting,setExtracting] = useState(false);
  const [extractionError,setExtractionError] = useState('');
  const [approved,setApproved] = useState(false);
  const [showMissing,setShowMissing]=useState(!!review);
  const [attachments,setAttachments]=useState<File[]>([]);
  const progress=useRef(new Map<File,UploadProgress>());
  const saved=useRef<InquiryResult>(undefined);
  const [submitted,setSubmitted]=useState(false);
  const [saving,setSaving]=useState(false);
  const idQuery=inquiryIdKey(isb);
  const match = clients.find(client=>inquiryIdKey(client.isb)===idQuery);
  const nameKey = inquiryNameKey(draft.name);
  const records=[...clients,...(directoryCards ?? []).filter(card=>!card.id)];
  const existing = !submitted && !!nameKey && records.find(card=>(!review || !card.id) && inquiryNameKey(card.name)===nameKey
    && (!idQuery || inquiryIdKey(card.isb)===idQuery));
  const duplicate = !submitted && !!match && !!nameKey && inquiries.some(inquiry=>
    inquiry.id!==review?.id && inquiry.client_id===match.id && inquiryNameKey(inquiry.draft.name)===nameKey);
  const possible = !match && idQuery.length>=2 ? records.filter(card=>inquiryIdKey(card.isb).includes(idQuery)).slice(0,4)
    : !match && nameKey.length>=3 ? records.filter(card=>inquiryNameKey(card.name).includes(nameKey)).slice(0,4) : [];
  function choose(value:string) {setIsb(value);setApproved(false);}
  async function extract() {
    setExtracting(true);setExtractionError('');
    try {setDraft(await api<Draft>('extract',{text:raw}));setApproved(false);setShowMissing(true);}
    catch (error) {setExtractionError((error as Error).message);}
    finally {setExtracting(false);}
  }
  const update=(key:keyof typeof draftFields,value:string)=>{
    setDraft({...draft,[key]:value,uncertain:draft.uncertain.filter(item=>item!==key)});setApproved(false);
  };
  return <div className="intake-layout">
    <section className="intake-pane" aria-label="Source and attachments">
      <h3>Source and attachments</h3>
      <Field title="Inquiry source"><select value={source} disabled={!!review || saving || submitted} onChange={event=>{
        setSource(event.target.value as Inquiry['source']);setApproved(false);
      }}>{options(sources)}</select></Field>
      {messaging && <Field title={source+' conversation'}><textarea rows={8} maxLength={12000} placeholder="Paste the customer’s message" value={raw}
        onChange={event=>{setRaw(event.target.value);setApproved(false);}} readOnly={!!review || saving || submitted}/></Field>}
      {messaging && !review && <div className="actions">
        <button type="button" disabled={!raw.trim() || extracting || saving || submitted} onClick={()=>void extract()}><Sparkles size={16}/>{extracting?'Extracting…':demo?'Extract sample draft':'Extract AI draft'}</button>
        {demo && source==='Messenger' && <button className="text-link" type="button" disabled={saving || submitted} onClick={()=>{setRaw(demoMessage);setApproved(false);}}>Use sample message</button>}
      </div>}
      {extractionError && <p className="notice error" role="alert">{extractionError} You can fill in the details manually.</p>}
      <Field title="Attachments"><input type="file" multiple disabled={saving || submitted} onChange={event=>setAttachments(Array.from(event.target.files ?? []))}/></Field>
      {[...files.filter(file=>file.inquiry_id===review?.id && review).map(file=>({name:file.name,file})),...attachments.map(file=>({name:file.name,file:null}))].map(({name,file},index)=>
        <p className="attachment-item actions" key={name+index}><Paperclip size={14}/>{file?.available?<a className="text-link" href={'/api/files/'+file.id}>{name}</a>:name}</p>)}
      <p className="muted">Up to 25 MB per file. Attachments are saved with the inquiry.</p>
    </section>
    <section className="intake-pane" aria-label="Review inquiry details"><h3>Review inquiry details</h3>
      <RecordForm label={submitted?'Retry attachments':match?'Link to existing client':isb.trim()?'Create new lead':'Save for inbox review'} disabled={extracting || !!existing || duplicate} submit={async form=>{
        if(existing || duplicate) return;
        attachments.forEach(validateFile);
        setSaving(true);
        try {
          if(!saved.current) {
            saved.current=await api<InquiryResult>('write',{op:'inquiry',id:review?.id,source,raw_text:messaging?raw:'',draft,isb:match?.isb ?? isb.trim(),
              matched_client:match?.id ?? null,create_client:form.get('create_client')==='on',approved});
            setSubmitted(true);
          }
          const result=saved.current;
          for(const file of attachments) await uploadFile(file,{op:'inquiry_file_prepare',inquiry_id:result.id},progress.current.get(file),value=>progress.current.set(file,value));
          await onSave(result);
        } finally {setSaving(false);}
      }}>
        {(Object.entries(draftFields) as [keyof typeof draftFields,string][]).map(([key,label])=>{
          const hint=draft.uncertain.includes(key)?'Check value':showMissing && !draft[key].trim()?'Missing':undefined;
          return <Field key={key} title={label} hint={hint} wide={key==='notes'}>
            {key==='notes'?<textarea rows={3} value={draft[key]} maxLength={4000} data-review={!!hint} readOnly={submitted} onChange={event=>update(key,event.target.value)}/>
              :<input value={draft[key]} data-review={!!hint} readOnly={submitted} onChange={event=>update(key,event.target.value)}/>}
          </Field>;
        })}
        <Field title="Assigned client ID (ISB or ASB)" wide><input value={isb} maxLength={64} required={!!review} readOnly={submitted}
          placeholder="e.g. ISB-1042 or ASB-1030" onChange={event=>choose(event.target.value)}/></Field>
        {!!possible.length && <div className="possible potential-matches wide"><strong>Possible matches</strong>
          {possible.map(card=><button type="button" key={card.id ?? card.isb} disabled={submitted} onClick={()=>choose(card.isb)}>{card.isb} · {card.name} · {card.address}</button>)}</div>}
        {match && <p className="notice wide">Matched client <strong>{match.name}</strong> · {match.isb} · {match.address}</p>}
        {existing ? <p className="notice error wide" role="alert">{idQuery
          ? `A client with this name and ID already exists (${existing.isb}).`
          : `A client with this name already exists (${existing.isb}). Verify the assigned client ID before saving.`}</p>
          : duplicate && <p className="notice error wide" role="alert">An inquiry with this client name and ID already exists.</p>}
        {!existing && !match && !!isb.trim() && <label className="wide checkbox"><input type="checkbox" required={!submitted} name="create_client" key={isb} disabled={submitted}/>This ID was assigned to a new client.</label>}
        {!existing && !isb.trim() && <p className="muted wide">An inquiry without an assigned client ID stays in Inbox Review.</p>}
        <label className="wide checkbox"><input type="checkbox" required={!submitted} checked={approved} disabled={submitted} onChange={event=>setApproved(event.target.checked)}/>I verified the inquiry details.</label>
        {submitted && <p className="muted wide">Inquiry saved. You can retry any remaining attachments.</p>}
      </RecordForm>
    </section>
  </div>;
}
export function ClientForm({client,employees,done}:{client:Client;employees:Employee[];done:()=>Promise<void>}) {
  return <RecordForm submit={async form=>{await write({op:'client',id:client.id,name:string(form,'name'),contact:string(form,'contact'),
    address:string(form,'address'),interest:string(form,'interest'),owner:optional(form,'owner'),
    next_action:string(form,'next_action'),archive_folder:string(form,'archive_folder')});await done();}}>
    <Field title="Client name"><input name="name" required defaultValue={client.name}/></Field>
    <Field title="Contact"><input name="contact" defaultValue={client.contact}/></Field>
    <Field title="Site address" wide><input name="address" defaultValue={client.address}/></Field>
    <Field title="Product interest"><input name="interest" defaultValue={client.interest}/></Field>
    <Field title="Owner"><People name="owner" employees={employees} selected={client.owner} blank="Unassigned"/></Field>
    <Field title="Next action"><input name="next_action" defaultValue={client.next_action}/></Field>
    <Field title="Approved archive folder name under 04 ASB_LEADS" wide><input name="archive_folder" defaultValue={client.archive_folder ?? ''}/></Field>
  </RecordForm>;
}
export function TaskForm({client,task,employees,done}:{client:Client;task?:Task;employees:Employee[];done:()=>Promise<void>}) {
  const [status,setStatus] = useState(task?.status ?? taskStatuses[0]);
  return <RecordForm label={task?'Update task':'Add task'} submit={async form=>{
    await write(task ? {op:'task_status',id:task.id,status,pending_reason:status==='Pending'?optional(form,'pending_reason'):null,
      next_check:status==='Pending'?optional(form,'next_check'):null} : {
      op:'task',client_id:client.id,title:string(form,'title'),assignee:string(form,'assignee'),due_date:optional(form,'due_date')
    }); await done();
  }}>
    {task ? <>
      <Field title="Status"><select value={status} onChange={event=>setStatus(event.target.value as Task['status'])}>{options(taskStatuses)}</select></Field>
      {status==='Pending' && <>
        <Field title="Next check date"><input type="date" name="next_check" required defaultValue={task.next_check ?? ''}/></Field>
        <Field title="Pending reason" wide><input name="pending_reason" required defaultValue={task.pending_reason ?? ''}/></Field>
      </>}
    </> : <>
      <Field title="Task" wide><input name="title" placeholder="e.g. Request an electric bill" required/></Field>
      <Field title="Assignee"><People name="assignee" employees={employees} selected={client.owner} required/></Field>
      <Field title="Due date"><input type="date" name="due_date"/></Field>
    </>}
  </RecordForm>;
}
export function VisitForm({client,visit,defaultDay,employees,calendars,done}:{client:Client;visit?:Visit;defaultDay?:string;employees:Employee[];calendars:Calendar[];done:()=>Promise<void>}) {
  const defaultStart = visit ? localVisit(visit.starts_at) : defaultDay ? defaultDay+'T09:00' : '';
  const defaultEnd = visit ? localVisit(visit.ends_at) : defaultDay ? defaultDay+'T10:00' : '';
  const scheduled=visit?.status==='Scheduled';
  const legacyCalendars=(visit?.calendar_ids.length ?? 0)>1;
  return <RecordForm label={scheduled?'Confirm changes':'Confirm booking'} secondaryLabel={scheduled?undefined:'Save tentative'} submit={async form=>{
    const confirmed=form.get('tentative')!=='yes';
    if (confirmed && form.get('confirm')!=='on') throw new Error('Confirm the visit details before booking.');
    const start=string(form,'start');
    const end=string(form,'end');
    await write({op:'visit',client_id:client.id,id:visit?.id,kind:string(form,'kind'),engineer:string(form,'engineer'),
      calendar_ids:form.getAll('calendar').map(Number),starts_at:start+':00+08:00',ends_at:end+':00+08:00',
      address:string(form,'address'),notes:string(form,'notes'),confirmed,expected_revision:visit?.revision});await done();
  }}>
    <Field title="Visit type"><select name="kind" defaultValue={visit?.kind}>{options(visitKinds)}</select></Field>
    <Field title="Engineer"><People name="engineer" employees={employees.filter(person=>person.role==='Engineer')} selected={visit?.engineer} required/></Field>
    <Field title="Start · Manila time"><input type="datetime-local" required name="start" defaultValue={defaultStart}/></Field>
    <Field title="End · Manila time"><input type="datetime-local" required name="end" defaultValue={defaultEnd}/></Field>
    <fieldset className="wide"><legend>Teamup sub-calendar</legend>
      {calendars.map(({id,label})=><label className="checkbox" key={id}><input name="calendar" type={legacyCalendars?'checkbox':'radio'} required={!legacyCalendars} value={id}
        defaultChecked={visit?.calendar_ids.includes(id) ?? false}/>{label}</label>)}
      {!calendars.length && <p className="error">An administrator must configure calendar destinations.</p>}
    </fieldset>
    <Field title="Site address" wide><input name="address" required maxLength={255} defaultValue={visit?.address ?? client.address}/></Field>
    <Field title="Notes" wide><textarea rows={3} name="notes" defaultValue={visit?.notes ?? ''}/></Field>
    <label className="checkbox wide"><input type="checkbox" name="confirm" required={scheduled}/> I confirmed the date, time and destination calendar.</label>
  </RecordForm>;
}
export function ProposalForm({client,proposal,done}:{client:Client;proposal?:Proposal;done:()=>Promise<void>}) {
  return <RecordForm label="Save proposal" submit={async form=>{
    await write({op:'proposal',client_id:client.id,id:proposal?.id,title:string(form,'title'),status:string(form,'status'),
      amount:optional(form,'amount')===null?null:Number(string(form,'amount')),notes:string(form,'notes')});await done();
  }}>
    <Field title="Proposal title" wide><input name="title" required defaultValue={proposal?.title}/></Field>
    <Field title="Amount (PHP)"><input type="number" step=".01" min="0" name="amount" defaultValue={proposal?.amount ?? ''}/></Field>
    <Field title="Status"><select name="status" defaultValue={proposal?.status}>{options(proposalStatuses)}</select></Field>
    <Field title="Notes" wide><textarea name="notes" defaultValue={proposal?.notes}/></Field>
  </RecordForm>;
}
export function FileForm({client,done,photos=false}:{client:Client;done:()=>Promise<void>;photos?:boolean}) {
  const progress=useRef(new Map<File,UploadProgress>());
  const [file,setFile]=useState<File>();
  return <RecordForm label={photos?'Upload photo':'Upload file'} pendingLabel="Uploading…" submit={async()=>{
    if(!file) throw new Error('Choose a file to upload.');
    await uploadFile(file,{op:'file_prepare',client_id:client.id},progress.current.get(file),value=>progress.current.set(file,value));
    await done();
  }}>
    <Field title={photos?'Photo':'File'} hint="Up to 25 MB" wide><input type="file" name="file" accept={photos?'image/*':undefined} required onChange={event=>setFile(event.target.files?.[0])}/></Field>
  </RecordForm>;
}
export function EmployeeForm({done,demo}:{done:()=>Promise<void>;demo:boolean}) {
  return <RecordForm label="Approve employee" submit={async form=>{
    await api('employees',{email:string(form,'email'),name:string(form,'name'),role:string(form,'role'),team:string(form,'team'),
      password:string(form,'password') || undefined});await done();
  }}>
    <Field title="Full name"><input name="name" required/></Field>
    <Field title="Email address"><input name="email" type="email" required/></Field>
    <Field title="Role"><select name="role" defaultValue="Sales/Intake">{options(roles)}</select></Field>
    <EmployeeTeamField/>
    {!demo && <Field title="Initial password" hint="Required for new Auth users" wide>
      <input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={72}/>
    </Field>}
  </RecordForm>;
}
export function EmployeeTeamField({team}:{team?:EmployeeTeam|null}) {
  return <Field title="Team"><select name="team" required defaultValue={team ?? ''}>
    <option value="" disabled>Select a team</option>{options(employeeTeams)}
  </select></Field>;
}
