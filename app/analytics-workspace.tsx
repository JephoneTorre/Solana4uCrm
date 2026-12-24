'use client';

import {useEffect,useMemo,useState} from 'react';
import {buildAnalytics,type AnalyticsFilters,type AnalyticsHistory} from '../lib/analytics';
import type {Directory} from '../lib/client-directory';
import {employeeTeams,type Snapshot} from '../lib/model';
import {api,Field} from './forms';
import {Empty,Section} from './workspace-ui';
import styles from './analytics-workspace.module.css';

const number=new Intl.NumberFormat('en-PH');
const percentage=new Intl.NumberFormat('en-PH',{style:'percent'});
const average=new Intl.NumberFormat('en-PH',{maximumFractionDigits:1});

export function AnalyticsWorkspace({data,directory,directoryError,today,refreshVersion}:{
  data:Snapshot;directory?:Directory;directoryError:string;today:string;refreshVersion:number;
}) {
  const [filters,setFilters]=useState<AnalyticsFilters>(()=>({from:today.slice(0,7)+'-01',to:today,team:'',location:''}));
  const [history,setHistory]=useState<AnalyticsHistory>();
  const [historyError,setHistoryError]=useState('');
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    let active=true;
    api<AnalyticsHistory>('analytics').then(result=>{
      if (active) {setHistory(result);setHistoryError('');}
    }).catch(error=>{
      if (active) {setHistory(undefined);setHistoryError(error.message);}
    });
    return ()=>{active=false;};
  },[refreshVersion,retry]);
  const report=useMemo(()=>buildAnalytics(data,directory,history,filters,today),[data,directory,history,filters,today]);
  const validRange=Boolean(filters.from && filters.to && filters.from<=filters.to);
  const totals=[
    {label:'New inquiries',value:report.inquiries,color:'blue'},
    {label:'Projects from inquiries',value:report.projectsFromInquiries,color:'violet',
      detail:report.linkedRate===null?undefined:percentage.format(report.linkedRate)+' of inquiries linked to a client'},
    {label:'Quotations marked sent',value:history?report.quotationsSent:null,color:'amber'},
    {label:'Installations completed',value:history?report.installationsCompleted:null,color:'teal',detail:'Moved from Installation to System Turnover'}
  ];
  return <>
    <section className={'panel '+styles.filters} aria-label="Analytics filters">
      <Field title="From date"><input type="date" value={filters.from} max={filters.to || undefined}
        onChange={event=>setFilters({...filters,from:event.target.value})}/></Field>
      <Field title="To date"><input type="date" value={filters.to} min={filters.from || undefined}
        onChange={event=>setFilters({...filters,to:event.target.value})}/></Field>
      <Field title="Team"><select value={filters.team} onChange={event=>setFilters({...filters,team:event.target.value as AnalyticsFilters['team']})}>
        <option value="">All teams</option>
        {employeeTeams.map(team=><option key={team}>{team}</option>)}<option>Unassigned</option>
      </select></Field>
      <Field title="Location"><input type="search" placeholder="City, municipality, or address" value={filters.location}
        onChange={event=>setFilters({...filters,location:event.target.value})}/></Field>
    </section>
    {historyError && <div className="notice status error" role="alert">{historyError}
      <button type="button" className="text-link" onClick={()=>{setHistoryError('');setRetry(value=>value+1);}}>Retry history</button>
    </div>}
    {!history && !historyError && <p className="muted" role="status">Loading CRM history…</p>}
    {validRange ? <>
      <section aria-labelledby="analytics-period">
        <h2 id="analytics-period" className="section-title">Selected date range</h2>
        <dl className={styles.totals}>{totals.map(({label,value,color,detail})=><div key={label} className={'dashboard-'+color}>
          <dt>{label}</dt><dd><span>{value===null?'—':number.format(value)}</span>{detail && <small>{detail}</small>}</dd>
        </div>)}</dl>
      </section>
      <div className="two-columns">
        <Section title="Inquiries by source">
          {report.sourceCounts.length ? <table className={styles.table} aria-label="Inquiries by source"><thead><tr>
            <th scope="col">Source</th><th scope="col">Inquiries</th>
          </tr></thead><tbody>{report.sourceCounts.map(([source,count])=><tr key={source}>
            <th scope="row">{source}</th><td>{number.format(count)}</td>
          </tr>)}</tbody></table> : <Empty>No inquiries match these filters.</Empty>}
        </Section>
        <Section title="Teamup client appointments">
          {directoryError ? <Empty>{directoryError}</Empty> : !directory ? <p className="empty" role="status">Loading Teamup records…</p> :
            report.calendarAppointmentCount ? <>
              <p className={styles.description}>{number.format(report.calendarAppointmentCount)} {report.calendarAppointmentCount===1?'appointment':'appointments'} across {number.format(report.calendarClientCount)} unique client {report.calendarClientCount===1?'ID':'IDs'}.</p>
              <table className={styles.table} aria-label="Appointments by Teamup calendar"><thead><tr>
                <th scope="col">Calendar</th><th scope="col">Appointments</th><th scope="col">Clients</th>
              </tr></thead><tbody>{report.calendars.filter(row=>row.appointments).map(row=><tr key={row.id}>
                <th scope="row">{row.name}</th><td>{number.format(row.appointments)}</td><td>{number.format(row.clients)}</td>
              </tr>)}</tbody></table>
            </> : <Empty>No Teamup appointments with a client ID match these filters.</Empty>}
        </Section>
      </div>
    </> : <p className="notice error" role="alert">Choose a start date on or before the end date.</p>}
    <section aria-labelledby="analytics-current">
      <h2 id="analytics-current" className="section-title">Current workload</h2>
      <div className="two-columns">
        <Section title="Work by team">
          <p className={styles.description}>Projects follow the client owner’s team. Tasks follow the assignee’s team.</p>
          <table className={styles.table} aria-label="Work by team"><thead><tr>
            <th scope="col">Team</th><th scope="col">Active projects</th><th scope="col">Open tasks</th><th scope="col">Overdue tasks</th>
          </tr></thead><tbody>{report.teams.map(row=><tr key={row.team}>
            <th scope="row"><span className={styles.team} data-team={row.team}>{row.team}</span></th>
            <td>{number.format(row.projects)}</td><td>{number.format(row.tasks)}</td><td>{number.format(row.overdue)}</td>
          </tr>)}</tbody></table>
        </Section>
        <Section title="Projects by stage">
          <p className={styles.description}>Average days are based on active projects with a recorded stage entry.</p>
          <table className={styles.table} aria-label="Projects by stage"><thead><tr>
            <th scope="col">Stage</th><th scope="col">Projects</th><th scope="col">Avg. days in stage</th>
          </tr></thead><tbody>{report.stages.map(row=><tr key={row.stage}>
            <th scope="row">{row.stage}</th><td>{number.format(row.count)}</td><td>{row.averageDays===null?'—':average.format(row.averageDays)}</td>
          </tr>)}</tbody></table>
        </Section>
      </div>
    </section>
  </>;
}
