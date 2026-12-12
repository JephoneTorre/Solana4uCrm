'use client';
import {useCallback,useEffect,useState} from 'react';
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

export function ClientAssessments({clientId,admin}:{clientId:string;admin:boolean}) {
  const [rows,setRows]=useState<Assessment[]>();
  const [error,setError]=useState('');
  const [retrying,setRetrying]=useState<string>();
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
          const href='/api/field-assessments/'+row.id+'/photos/'+photo.id;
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
