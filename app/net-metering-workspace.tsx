'use client';

import {useCallback,useEffect,useRef,useState} from 'react';
import {ArrowLeft,Bell,FileText,Plus} from 'lucide-react';
import {searchText} from '../lib/client-directory';
import {manilaDay,type Client,type ClientFile,type Employee} from '../lib/model';
import {netMeteringPhases,netMeteringStatuses,requirementStatuses,
  type NetMeteringApplication,type NetMeteringPhase,type NetMeteringRequirement,type NetMeteringStatus} from '../lib/net-metering';
import type {NetMeteringAction} from '../lib/validation';
import {api,Field,RecordForm,uploadFile,type UploadProgress} from './forms';
import {dateLabel,Dialog} from './workspace-ui';
import styles from './net-metering-workspace.module.css';

type Editor = {kind:'move'|'utility'|'turnover'} | {kind:'remind';phase:NetMeteringPhase} |
  {kind:'requirement';phase:NetMeteringPhase;requirement?:NetMeteringRequirement};

const phaseLabel = (phase:NetMeteringPhase) => netMeteringPhases[phase-1].label;
const matchesClient = (client:Client,query:string) => [client.isb,client.name,client.address].some(value=>searchText(value).includes(query));
const value = (form:FormData,field:string) => String(form.get(field) ?? '');
const remaining = (application:NetMeteringApplication) => application.requirements.filter(item=>item.status!=='Received');

export function NetMeteringWorkspace({clients,employees,files,canAssign,initialClient,openClient,onWorkspaceChange}: {
  clients:Client[];employees:Employee[];files:ClientFile[];canAssign:boolean;initialClient?:string;
  openClient:(id:string)=>void;onWorkspaceChange:()=>Promise<void>;
}) {
  const [applications,setApplications] = useState<NetMeteringApplication[]>();
  const [error,setError] = useState('');
  const [query,setQuery] = useState('');
  const [selected,setSelected] = useState<string>();
  const [editor,setEditor] = useState<Editor>();
  const [message,setMessage] = useState('');
  const requestVersion = useRef(0);
  const clientShortcut = useRef(initialClient);

  const reload = useCallback(async()=>{
    const version = ++requestVersion.current;
    try {
      const latest = await api<NetMeteringApplication[]>('net-metering');
      if (version===requestVersion.current) {setApplications(latest);setError('');}
    } catch (issue) {
      if (version===requestVersion.current) setError((issue as Error).message);
    }
  },[]);

  useEffect(()=>{
    function refreshVisible() {if (!document.hidden) void reload();}
    void reload();
    const timer = window.setInterval(refreshVisible,20000);
    window.addEventListener('focus',refreshVisible);
    return ()=>{requestVersion.current++;window.clearInterval(timer);window.removeEventListener('focus',refreshVisible);};
  },[reload]);

  useEffect(()=>{
    const id = clientShortcut.current;
    if (!id || !applications) return;
    clientShortcut.current = undefined;
    if (applications.some(item=>item.client_id===id)) setSelected(id);
    else setMessage('No net metering application is available for this client.');
  },[applications]);

  const clientById = new Map(clients.map(client=>[client.id,client]));
  const cards = (applications ?? []).flatMap(application=>{
    const client = clientById.get(application.client_id);
    return client && matchesClient(client,searchText(query)) ? [{application,client}] : [];
  }).sort((a,b)=>a.client.name.localeCompare(b.client.name));
  const application = applications?.find(item=>item.client_id===selected);
  const client = selected ? clientById.get(selected) : undefined;
  const carryover = application ? remaining(application).filter(item=>item.phase<application.phase).length : 0;
  const today = manilaDay();

  async function save(action:NetMeteringAction,statusMessage:string) {
    const updated = await api<NetMeteringApplication>('net-metering',action);
    requestVersion.current++;
    setApplications(current=>[...(current ?? []).filter(item=>item.client_id!==updated.client_id),updated]);
    setError('');
    setMessage(statusMessage);
  }

  function closeDetails() {setSelected(undefined);setEditor(undefined);}

  return <>
    <div className={styles.toolbar}>
      <Field title="Search applications"><input type="search" placeholder="Name, client ID or site address" value={query} onChange={event=>setQuery(event.target.value)}/></Field>
      <p className="muted">New cards open when a client chooses net metering at contract signing.</p>
    </div>
    <p className={styles.status} role="status">{message}</p>
    {error && <div className="notice error" role="alert">{error} <button type="button" className="text-link" onClick={()=>void reload()}>Retry</button></div>}
    {!applications && !error && <p className="muted" role="status">Loading net metering applications…</p>}
    {applications && <div className={styles.board} role="region" aria-label="Net metering whiteboard" tabIndex={0}>
      {netMeteringStatuses.map((status,index)=>{
        const column = cards.filter(card=>card.application.status===status);
        return <section className={styles.column} key={status} aria-labelledby={`net-metering-status-${index}`} data-column={index}>
          <header><h2 id={`net-metering-status-${index}`}>{status}</h2><span className="count">{column.length}</span></header>
          {column.length===0 ? <p className="muted">{query.trim()?'No matching applications':'No applications'}</p> : <ul>
            {column.map(({application:item,client:record})=>{
              const missing = remaining(item).length;
              const phasesWithoutReminder = netMeteringPhases.filter(phase=>phase.id<=item.phase &&
                !item.reminders.some(reminder=>reminder.phase===phase.id)).length;
              const overdue = item.reminders.some(({task})=>{
                const due = task?.next_check ?? task?.due_date;
                return task?.status!=='Done' && !!due && due<today;
              });
              return <li key={record.id}>
                <button type="button" className={styles.card} onClick={()=>{setSelected(record.id);setEditor(undefined);}}>
                  <strong>{record.name}</strong><small>{record.isb}</small>
                  <span>{phaseLabel(item.phase)}</span>
                  {item.pending_reason && <small className={styles.pending}>{item.pending_reason}</small>}
                  <span className={styles.badges}>
                    {missing>0 && <span className="badge warning">{missing} outstanding</span>}
                    {overdue && <span className="badge negative">Reminder overdue</span>}
                    {item.status!=='Done' && phasesWithoutReminder>0 && <span className="badge neutral">
                      {phasesWithoutReminder} {phasesWithoutReminder===1?'phase needs':'phases need'} a reminder
                    </span>}
                  </span>
                </button>
              </li>;
            })}
          </ul>}
        </section>;
      })}
    </div>}
    {application && client && <Dialog title={`${client.name} · Net metering`} close={closeDetails} className={styles.detailDialog}>
      <div className={styles.details}>
        <div className={styles.clientDetails}><p className="muted">{client.isb}{client.address && ` · ${client.address}`}</p>
          {!editor && <button type="button" className="text-link" onClick={()=>openClient(client.id)}>Open project progress</button>}
        </div>
        {editor ? <>
          <button type="button" className="text-link" onClick={()=>setEditor(undefined)}><ArrowLeft size={15} aria-hidden="true"/>Back to application</button>
          <ApplicationEditor key={editor.kind} editor={editor} application={application} client={client} employees={employees}
            files={files.filter(file=>file.client_id===client.id && file.available)} today={today} save={async(action,notice)=>{
              await save(action,notice);
              setEditor(undefined);
              if (action.op==='remind' || action.op==='final_turnover' || (action.op==='requirement' && action.file_id)) await onWorkspaceChange();
            }}/>
        </> : <>
          <div className={styles.applicationStatus}>
            <span><small>Whiteboard status</small><strong>{application.status}</strong></span>
            {application.status!=='Done' && <button className="compact" type="button" onClick={()=>setEditor({kind:'move'})}>Move application</button>}
            {application.pending_reason && <p>{application.pending_reason}</p>}
          </div>
          {message && <p className="muted" role="status">{message}</p>}
          {carryover>0 && <p className="notice">
            {carryover} outstanding from earlier phases. Review them with the current team.
          </p>}
          <ol className={styles.phases}>
            {netMeteringPhases.map(phase=>{
              const requirements = application.requirements.filter(item=>item.phase===phase.id);
              const reminders = application.reminders.filter(item=>item.phase===phase.id);
              return <li className={styles.phase} key={phase.id} data-current={application.phase===phase.id}>
                <header><span className={styles.phaseNumber}>{phase.id}</span><h3>{phase.label}</h3>
                  {application.phase===phase.id && <span className="badge positive">{application.status==='Done'?'Completed':'Current phase'}</span>}
                </header>
                <p className="muted">{phase.guidance}</p>
                {requirements.length ? <ul className={styles.requirements}>
                  {requirements.map(item=><li key={item.id}>
                    <button type="button" className="text-link" onClick={()=>setEditor({kind:'requirement',phase:phase.id,requirement:item})}>{item.label}</button>
                    <span className={`badge ${item.status==='Received'?'positive':item.status==='Requested'?'neutral':'warning'}`}>{item.status}</span>
                    {item.file_id && <a className={styles.fileLink} href={`/api/files/${item.file_id}`}><FileText size={14} aria-hidden="true"/>
                      {files.find(file=>file.id===item.file_id)?.name ?? 'Download attached file'}
                    </a>}
                  </li>)}
                </ul> : <p className="muted">No requirements added.</p>}
                {reminders.length ? <details className={styles.reminders}>
                  <summary>{reminders.length} {reminders.length===1?'reminder':'reminders'} assigned</summary>
                  <ul>{reminders.map(({task_id,created_at,task})=>{
                    const due = task?.next_check ?? task?.due_date;
                    const assignee = employees.find(person=>person.id===task?.assignee);
                    return <li key={task_id}>{task ? `${assignee?.name ?? 'Assignee'} · ${task.status}${due ? ` · Due ${dateLabel(due)}` : ''}` :
                      `Reminder assigned ${dateLabel(created_at)}`}</li>;
                  })}</ul>
                </details> : <p className="muted"><Bell size={14} aria-hidden="true"/> No reminder assigned</p>}
                <div className="actions">
                  <button className="compact" type="button" onClick={()=>setEditor({kind:'requirement',phase:phase.id})}><Plus size={15} aria-hidden="true"/>Add requirement</button>
                  {canAssign && <button className="compact" type="button" onClick={()=>setEditor({kind:'remind',phase:phase.id})}><Bell size={15} aria-hidden="true"/>Assign reminder</button>}
                </div>
              </li>;
            })}
          </ol>
          {(application.phase===4 || application.status==='Done') && <section className={styles.phase} aria-labelledby="net-metering-closeout">
            <h3 id="net-metering-closeout">Utility processing and final turnover</h3>
            {application.utility_activated_at && <p>Utility activation confirmed {dateLabel(application.utility_activated_at)}.</p>}
            {application.final_turnover_at && <p>Final Net Metering Turnover recorded {dateLabel(application.final_turnover_at)}.</p>}
            {application.status==='Done' && !application.final_turnover_at && <p className="muted">Previously marked Done.</p>}
            {canAssign && application.status!=='Done' && <div className="actions">
              <button className="primary compact" type="button" onClick={()=>setEditor({kind:application.utility_activated_at?'turnover':'utility'})}>
                {application.utility_activated_at?'Record final net metering turnover':'Record utility activation'}
              </button>
            </div>}
          </section>}
        </>}
      </div>
    </Dialog>}
  </>;
}

function ApplicationEditor({editor,application,client,employees,files,today,save}: {
  editor:Editor;application:NetMeteringApplication;client:Client;employees:Employee[];files:ClientFile[];today:string;
  save:(action:NetMeteringAction,notice:string)=>Promise<void>;
}) {
  const [status,setStatus] = useState(application.status);
  const uploads = useRef(new Map<File,UploadProgress>());
  const [upload,setUpload] = useState<File>();
  const client_id = client.id;
  if (editor.kind==='move') return <>
    <h3>Move application</h3>
    <RecordForm label="Save status" submit={form=>save({op:'move',client_id,status,pending_reason:value(form,'reason')},'Whiteboard status updated.')}>
      <Field title="Whiteboard status" wide><select value={status} onChange={event=>setStatus(event.target.value as NetMeteringStatus)}>
        {netMeteringStatuses.filter(item=>item!=='Done' && (application.phase===4 || item==='To prepare' || item==='Pending')).map(item=><option key={item}>{item}</option>)}
      </select></Field>
      {status==='Pending' && <Field title="What is holding up the application?" wide><textarea rows={3} name="reason" maxLength={500} required defaultValue={application.pending_reason}/></Field>}
    </RecordForm>
  </>;
  if (editor.kind==='utility') return <>
    <h3>Record utility activation</h3>
    <RecordForm label="Confirm activation" submit={()=>save({op:'utility_activated',client_id},'Utility activation recorded.')}>
      <label className="checkbox wide"><input type="checkbox" required/>The utility confirmed net metering activation.</label>
    </RecordForm>
  </>;
  if (editor.kind==='turnover') return <>
    <h3>Final Net Metering Turnover</h3>
    <RecordForm label="Complete final turnover" submit={form=>{
      if (!form.has('notified') || !form.has('documents') || !form.has('credits')) throw new Error('Confirm each turnover step.');
      return save({op:'final_turnover',client_id,notified:true,documents_handed_over:true,credits_explained:true},'Final turnover recorded. Project complete.');
    }}>
      <label className="checkbox wide"><input name="notified" type="checkbox" required/>Client notified</label>
      <label className="checkbox wide"><input name="documents" type="checkbox" required/>Final documents handed over</label>
      <label className="checkbox wide"><input name="credits" type="checkbox" required/>Export credits explained</label>
    </RecordForm>
  </>;
  if (editor.kind==='remind') return <>
    <h3>Assign reminder for {phaseLabel(editor.phase)}</h3>
    <RecordForm label="Assign reminder" submit={form=>save({op:'remind',client_id,phase:editor.phase,assignee:value(form,'assignee'),
      due_date:value(form,'due_date')},'Reminder assigned in My Tasks.')}>
      <Field title="Assignee"><select name="assignee" required defaultValue={client.owner ?? ''}>
        <option value="">Select an employee</option>
        {employees.filter(person=>person.active).map(person=><option key={person.id} value={person.id}>{person.name} · {person.role}</option>)}
      </select></Field>
      <Field title="Due date"><input type="date" name="due_date" required defaultValue={today}/></Field>
    </RecordForm>
  </>;
  if (editor.kind==='requirement') {
    const item = editor.requirement;
    return <>
      <h3>{item ? 'Edit requirement' : 'Add requirement'} · {phaseLabel(editor.phase)}</h3>
      <RecordForm label="Save requirement" submit={async form=>{
        const label = value(form,'label').trim();
        if (!label) throw new Error('Enter the name of the requirement.');
        let fileId = value(form,'file') || null;
        if (upload) {
          await uploadFile(upload,{op:'file_prepare',client_id},uploads.current.get(upload),progress=>uploads.current.set(upload,progress));
          fileId = uploads.current.get(upload)?.id ?? null;
        }
        await save({op:'requirement',client_id,phase:editor.phase,id:item?.id,label,
          status:value(form,'status') as NetMeteringRequirement['status'],file_id:fileId},'Requirement saved.');
      }}>
        <Field title="Requirement name" wide><input name="label" maxLength={160} required defaultValue={item?.label} placeholder="e.g. Signed application form"/></Field>
        <Field title="Collection status"><select name="status" defaultValue={item?.status ?? 'Needed'}>
          {requirementStatuses.map(option=><option key={option}>{option}</option>)}
        </select></Field>
        <Field title="Attach an existing client file" wide><select name="file" defaultValue={item?.file_id ?? ''}>
          <option value="">No file attached</option>
          {item?.file_id && !files.some(file=>file.id===item.file_id) && <option value={item.file_id}>Current attachment</option>}
          {files.map(file=><option key={file.id} value={file.id}>{file.name}</option>)}
        </select></Field>
        <Field title="Or upload a client file" hint="Up to 25 MB" wide><input type="file" onChange={event=>setUpload(event.target.files?.[0])}/></Field>
      </RecordForm>
    </>;
  }
}
