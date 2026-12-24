'use client';

import {useEffect,useRef,useState} from 'react';
import {ArrowRight,Bell,Search} from 'lucide-react';
import type {InstallationReminder} from '../lib/calendar-model';
import {searchText} from '../lib/client-directory';
import {api} from './forms';
import {dateLabel,Empty,Section} from './workspace-ui';

export function InstallationReminders({open,refreshVersion}:{open:(id:string)=>void;refreshVersion:number}) {
  const [items,setItems]=useState<InstallationReminder[]>([]);
  const [error,setError]=useState('');
  const [query,setQuery]=useState('');
  const list=useRef<HTMLDivElement>(null);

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

  const panel={title:'Residential waiting for Installation',className:'dashboard-panel dashboard-blue',icon:<Bell size={18} aria-hidden="true"/>};
  if (error) return <Section {...panel}><Empty>{error}</Empty></Section>;
  if (!items.length) return null;
  const terms=searchText(query).split(/[\s_-]+/).filter(Boolean);
  const matches=terms.length?items.filter(item=>{
    const text=searchText([item.name,item.isb,item.details.location].join(' ')).replace(/[_-]+/g,' ');
    return terms.every(term=>text.includes(term));
  }):items;
  return <Section {...panel} action={<span className="badge warning" role="status">
    {terms.length?`${matches.length} of ${items.length} waiting`:`${items.length} waiting`}
  </span>}>
    <label className="installation-reminder-search">
      <Search size={16} aria-hidden="true"/>
      <span className="sr-only">Search installation reminders</span>
      <input type="search" placeholder="Search by name, client ID, or location" value={query} onChange={event=>{
        setQuery(event.target.value);
        if(list.current) list.current.scrollTop=0;
      }}/>
    </label>
    {matches.length?<div className="installation-reminder-scroll" ref={list} tabIndex={0} role="region" aria-label="Installation reminders">
      <ul className="record-list">{matches.map(item=><li className="record" key={item.id}>
        <span className="record-marker task-marker"><Bell size={17} aria-hidden="true"/></span>
        <div className="grow">
          <button className="record-title" onClick={()=>open(item.id)}>{item.name}</button>
          <p className="record-meta">{item.isb && item.isb+' · '}{dateLabel(item.details.start_dt)}
            {item.details.location && ' · '+item.details.location}</p>
          {item.sync_status!=='Synced' && <p className="record-meta">{item.sync_status==='Pending'?'Sync pending':'Sync needs review'}</p>}
        </div>
        <button className="compact" onClick={()=>open(item.id)} aria-label={'Open Residential event for '+item.name}>
          <span>View event</span><ArrowRight size={15} aria-hidden="true"/>
        </button>
      </li>)}</ul>
    </div>:<Empty>No installation reminders match your search.</Empty>}
  </Section>;
}
