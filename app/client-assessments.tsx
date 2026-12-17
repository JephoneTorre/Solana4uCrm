'use client';
import {useCallback,useEffect,useState} from 'react';
import {Camera,Download} from 'lucide-react';
import {api} from './forms';
import {Empty,Section,dateLabel,timeLabel} from './workspace-ui';
import styles from './client-assessments.module.css';

type Assessment={
  id:string; visit_id:string; visit_kind:string; starts_at:string; engineer:string;
  submitted_at:string|null; description:string|null; drive_status:string; drive_error?:string|null;
  drive_folder?:string|null; photos:{id:string;caption:string;mime:string}[];
};

const archiveLabel:Record<string,string>={
  Pending:'Drive archive pending',Running:'Archiving to Drive',Archived:'Archived to Drive',
  Review:'Drive archive needs review',Legacy:'Saved to CRM'
};
const photoUrl=(assessment:string,photo:string)=>'/api/field-assessments/'+assessment+'/photos/'+photo;

function useClientAssessments(clientId:string) {
  const [rows,setRows]=useState<Assessment[]>();
  const [error,setError]=useState('');
  const load=useCallback(async(signal?:AbortSignal)=>{
    try {
      const results=await api<Assessment[]>('clients/'+clientId+'/assessments');
      if (!signal?.aborted) {setRows(results);setError('');}
    } catch(issue) {
      if (!signal?.aborted) setError(issue instanceof Error?issue.message:'Assessments are unavailable.');
    }
  },[clientId]);
  useEffect(()=>{
    const controller=new AbortController();
    void load(controller.signal);
    const timer=window.setInterval(()=>void load(controller.signal),15000);
    return ()=>{controller.abort();window.clearInterval(timer);};
  },[load]);
  return {rows,error,load,setError};
}

export function ClientAssessmentFiles({clientId,hasOtherFiles}:{clientId:string;hasOtherFiles:boolean}) {
  const {rows,error}=useClientAssessments(clientId);
  if (error) return <p role="alert" className="error">{error}</p>;
  if (!rows) return <p className="muted" role="status">Loading assessment photos…</p>;
  const photos=rows.flatMap(row=>row.photos.map((photo,index)=>({row,photo,label:row.visit_kind+' photo '+(index+1)})));
  if (!photos.length) return hasOtherFiles?null:<Empty>No files uploaded.</Empty>;
  return <ul className="record-list" aria-label="Assessment photos">{photos.map(({row,photo,label})=>
    <li className="record" key={row.id+':'+photo.id}>
      <span className="record-marker file-marker"><Camera size={16} aria-hidden/></span>
      <div className="grow"><strong>{label}</strong>
        <p className="record-meta">{row.engineer}{row.submitted_at && ' · '+dateLabel(row.submitted_at)}</p>
        {photo.caption && <p className="record-meta break-words">{photo.caption}</p>}
        <div className="actions file-status"><span className="badge positive">Available in CRM</span>
          <span className={'badge '+(row.drive_status==='Archived'?'positive':row.drive_status==='Review'?'negative':'neutral')}>
            {archiveLabel[row.drive_status]}
          </span>
        </div>
      </div>
      <a className="button-link compact" aria-label={'Download '+label} href={photoUrl(row.id,photo.id)+'?download'}>
        <Download size={14} aria-hidden/>Download
      </a>
    </li>)}</ul>;
}

export function ClientAssessments({clientId,admin}:{clientId:string;admin:boolean}) {
  const {rows,error,load,setError}=useClientAssessments(clientId);
  const [retrying,setRetrying]=useState<string>();

  async function retry(id:string) {
    setRetrying(id);
    try {await api('field-assessments/'+id+'/retry-drive',{});await load();}
    catch(issue) {setError(issue instanceof Error?issue.message:'The retry could not be queued.');}
    finally {setRetrying(undefined);}
  }

  return <Section title="Field assessments" action={<button onClick={()=>void load()}>Refresh</button>}>
    {error && <p role="alert" className="error">{error}</p>}
    {!rows && !error && <p role="status">Loading assessments…</p>}
    {rows?.length===0 && <Empty>No submitted assessments for this client.</Empty>}
    <ul className={styles.list}>
      {rows?.map(row=><li key={row.id} className={styles.assessment}>
        <div className={styles.heading}>
          <div>
            <h3>{row.visit_kind}</h3>
            <p className="record-meta">{dateLabel(row.starts_at)} at {timeLabel(row.starts_at)} PHT</p>
            <p className="record-meta break-words">Visit ID {row.visit_id}</p>
          </div>
          <span className={'badge '+(row.drive_status==='Review'?'negative':'neutral')}>{archiveLabel[row.drive_status]}</span>
        </div>
        <p className="record-meta">Submitted by {row.engineer}{row.submitted_at && <> on {dateLabel(row.submitted_at)} at {timeLabel(row.submitted_at)} PHT</>}</p>
        <p className={styles.description}>{row.description}</p>
        {!!row.photos.length && <ul className={styles.photos}>{row.photos.map((photo,index)=>{
          const href=photoUrl(row.id,photo.id);
          const label='Photo '+(index+1);
          return <li key={photo.id}>
            {['image/jpeg','image/png','image/webp'].includes(photo.mime) &&
              <a href={href} target="_blank" rel="noreferrer" aria-label={'Open '+label}>
                {/* The same-origin route checks the CRM session for every request. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={href} alt={photo.caption || label} loading="lazy" width={240} height={160}/>
              </a>}
            {photo.caption && <p className={styles.caption}>{photo.caption}</p>}
            <a className="text-link" href={href+'?download'}>Download {label.toLowerCase()}</a>
          </li>;
        })}</ul>}
        {row.drive_folder && <a className="text-link" href={'https://drive.google.com/drive/folders/'+encodeURIComponent(row.drive_folder)}
          target="_blank" rel="noreferrer">Open in Drive</a>}
        {row.drive_error && <p className="record-meta">{row.drive_error}</p>}
        {admin && (row.drive_status==='Review' || (row.drive_status==='Pending' && row.drive_error)) &&
          <button disabled={!!retrying} onClick={()=>void retry(row.id)}>{retrying===row.id?'Queuing…':'Retry Drive archive'}</button>}
      </li>)}
    </ul>
  </Section>;
}
