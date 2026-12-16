'use client';

import {useEffect,useState} from 'react';
import {ArrowRight,Bell} from 'lucide-react';
import type {InstallationReminder} from '../lib/calendar-model';
import {api} from './forms';
import {dateLabel,Empty,Section} from './workspace-ui';

export function InstallationReminders({open,refreshVersion}:{open:(id:string)=>void;refreshVersion:number}) {
  const [items,setItems]=useState<InstallationReminder[]>([]);
  const [error,setError]=useState('');
  const [expanded,setExpanded]=useState(false);

  useEffect(()=>{
    let active=true;
    let generation=0;
    async function load() {
      if (document.hidden) return;
      const request=++generation;
      try {
        const reminders=await api<InstallationReminder[]>('calendars/installation-reminders');
        if (active && request===generation) {setItems(reminders);setError('');}
      } catch (error) {
        if (active && request===generation) {setItems([]);setError((error as Error).message);}
      }
    }
    void load();
    const timer=window.setInterval(load,30000);
    window.addEventListener('focus',load);
    return ()=>{active=false;window.clearInterval(timer);window.removeEventListener('focus',load);};
  },[refreshVersion]);

  if (error) return <Section title="Residential waiting for Installation"><Empty>{error}</Empty></Section>;
  if (!items.length) return null;
  return <Section title="Residential waiting for Installation" action={items.length>5
    ? <button className="text-link" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      {expanded?'Show fewer':'Show all '+items.length}</button>
    : <span className="badge warning">{items.length} waiting</span>}>
    <ul className="record-list">{(expanded?items:items.slice(0,5)).map(item=><li className="record" key={item.id}>
      <span className="record-marker task-marker"><Bell size={17} aria-hidden="true"/></span>
      <div className="grow">
        <button className="record-title" onClick={()=>open(item.id)}>{item.name}</button>
        <p className="record-meta">{item.isb} · {dateLabel(item.details.start_dt)}
          {item.details.location && ' · '+item.details.location}</p>
        {item.sync_status!=='Synced' && <p className="record-meta">{item.sync_status==='Pending'?'Sync pending':'Sync needs review'}</p>}
      </div>
      <button className="compact" onClick={()=>open(item.id)} aria-label={'Open Residential event for '+item.name}>
        <span>View event</span><ArrowRight size={15} aria-hidden="true"/>
      </button>
    </li>)}</ul>
  </Section>;
}
