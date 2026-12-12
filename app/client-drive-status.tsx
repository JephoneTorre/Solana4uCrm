'use client';
import {useEffect,useState} from 'react';
import {api} from './forms';

type Status={state:'Pending'|'Running'|'Archived'|'Review';folder:string|null;pending:number;review:number;error:string|null};
type DriveState={connected:boolean;status:Status|null};

export function ClientDriveStatus({clientId,admin}:{clientId:string;admin:boolean}) {
  const [status,setStatus]=useState<Status|null>(null);
  const [connected,setConnected]=useState<boolean|null>(null);
  const [error,setError]=useState('');
  const [retrying,setRetrying]=useState(false);
  const route=`clients/${clientId}/drive`;
  useEffect(()=>{
    let active=true;
    let next:ReturnType<typeof setTimeout>|undefined;
    async function load() {
      try {
        const {connected,status:current}=await api<DriveState>(route);
        if (!active) return;
        setConnected(connected);
        setStatus(current);
        if (current) next=setTimeout(load,15000);
      } catch (issue) {
        if (active) setError(issue instanceof Error ? issue.message : 'Drive status is unavailable.');
      }
    }
    void load();
    return ()=>{active=false;clearTimeout(next);};
  },[route]);

  async function retry() {
    setRetrying(true);
    setError('');
    try {
      await api(route,{});
      setStatus((await api<DriveState>(route)).status);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Could not retry Drive archiving.');
    } finally {
      setRetrying(false);
    }
  }

  if (connected===false) return <p className="record-meta">Google Drive archiving is not connected.</p>;
  if (!status) return error ? <p role="status">{error}</p> : null;
  const needsReview=status.state==='Review' || status.review>0;
  return <div>
    <div className="actions">
      {status.state==='Archived' && status.folder && <a className="button-link compact" target="_blank" rel="noreferrer"
        href={`https://drive.google.com/drive/folders/${encodeURIComponent(status.folder)}`}>Open Drive folder</a>}
      {(status.state==='Pending' || status.state==='Running') && <span>Drive folder pending</span>}
      {status.pending>0 && <span>{status.pending} {status.pending===1?'file':'files'} waiting for Drive</span>}
      {needsReview && <span>Drive archive needs review</span>}
      {admin && needsReview && <button className="compact" onClick={()=>void retry()} disabled={retrying}>Retry Drive archive</button>}
    </div>
    {(error || status.error) && <p className="record-meta" role="status">{error || status.error}</p>}
  </div>;
}
