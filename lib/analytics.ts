import {appointmentTime,clientIdSearchKey,isClosed,searchText,type Directory} from './client-directory';
import {employeeTeams,manilaDay,projectStage,projectStages,stages,type Activity,type EmployeeTeam,type Snapshot} from './model';

type Stage = typeof stages[number];
type ReportTeam = EmployeeTeam|'Unassigned';
export type AnalyticsFilters = {from:string;to:string;team:ReportTeam|'';location:string};
export type AnalyticsHistory = {
  stages:{clientId:string;at:string;from:Stage|null;to:Stage}[];
  sent:{clientId:string;quotationId:string;at:string}[];
};

const day=86400000;
type ActivityCounts = {inquiries:number;quotationsSent:number;installationsCompleted:number};
export type AnalyticsTrend = {daysPerPeriod:number;periods:({from:string;to:string}&ActivityCounts)[]};

function activityTrend(first:number,end:number,dates:Record<keyof ActivityCounts,string[]>):AnalyticsTrend {
  const days=(end-first)/day;
  const daysPerPeriod=days<=7?1:Math.ceil(days/56)*7;
  const span=daysPerPeriod*day;
  const periods:AnalyticsTrend['periods']=[];
  for (let start=first;start<end;start+=span) {
    periods.push({from:manilaDay(new Date(start)),to:manilaDay(new Date(Math.min(start+span,end)-day)),
      inquiries:0,quotationsSent:0,installationsCompleted:0});
  }
  for (const metric of ['inquiries','quotationsSent','installationsCompleted'] as const) {
    for (const date of dates[metric]) periods[Math.floor((appointmentTime(date)-first)/span)][metric]++;
  }
  return {daysPerPeriod,periods};
}

export function collectAnalyticsHistory(rows:Pick<Activity,'entity'|'entity_id'|'client_id'|'changes'|'created_at'>[],history:AnalyticsHistory) {
  const isStage=(value:unknown):value is Stage=>stages.some(stage=>stage===value);
  for (const row of rows) {
    if (!row.client_id) continue;
    const at=row.created_at;
    if (row.entity==='proposals' && row.changes.status?.to==='Sent') {
      history.sent.push({clientId:row.client_id,quotationId:row.entity_id,at});
    }
    if (row.entity==='clients' && isStage(row.changes.stage?.to)) {
      const {from,to}=row.changes.stage;
      history.stages.push({clientId:row.client_id,at,from:isStage(from)?from:null,to});
    }
  }
}

export function buildAnalytics(data:Snapshot,directory:Directory|undefined,history:AnalyticsHistory|undefined,filters:AnalyticsFilters,today:string) {
  const first=appointmentTime(filters.from),end=appointmentTime(filters.to)+day;
  const inRange=(at:string)=>{
    const time=appointmentTime(at);
    return time>=first && time<end;
  };
  const location=searchText(filters.location);
  const matchesLocation=(address:string)=>searchText(address).includes(location);
  const teamsByEmployee=new Map(data.employees.map(employee=>[employee.id,employee.team]));
  const teamOf=(employee:string|null):ReportTeam=>(employee && teamsByEmployee.get(employee)) || 'Unassigned';
  const matchesTeam=(employee:string|null)=>!filters.team || teamOf(employee)===filters.team;
  const clientsById=new Map(data.clients.map(client=>[client.id,client]));
  const visibleProjects=new Set(data.clients.filter(client=>matchesLocation(client.address) && matchesTeam(client.owner)).map(client=>client.id));
  const inquiries=data.inquiries.filter(inquiry=>{
    const client=inquiry.client_id?clientsById.get(inquiry.client_id):undefined;
    return inRange(inquiry.created_at) && matchesLocation(client?.address || inquiry.draft.address || '') && matchesTeam(client?.owner ?? null);
  });
  const linked=inquiries.filter(inquiry=>inquiry.client_id);
  const projectsFromInquiries=new Set(linked.map(inquiry=>inquiry.client_id)).size;
  const sourceCounts=new Map<string,number>();
  for (const {source} of inquiries) sourceCounts.set(source,(sourceCounts.get(source) ?? 0)+1);

  const teams=([...employeeTeams,'Unassigned'] as const).filter(team=>!filters.team || team===filters.team)
    .map(team=>({team,projects:0,tasks:0,overdue:0}));
  const teamRows=new Map(teams.map(row=>[row.team,row]));
  const stageRows=projectStages.map(stage=>({stage,count:0,days:0,tracked:0}));
  const stageCounts=new Map(stageRows.map(row=>[row.stage,row]));
  const stageEntry=new Map<string,{stage:ReturnType<typeof projectStage>;at:string}>();
  const installationDates=new Map<string,string>();
  for (const change of history?.stages ?? []) {
    const {clientId,at,from,to}=change;
    const stage=projectStage(to);
    if (from!==null && projectStage(from)===stage) continue;
    stageEntry.set(clientId,{stage,at});
    if (from==='Installation' && to==='System Turnover' && !installationDates.has(clientId)) installationDates.set(clientId,at);
  }
  for (const client of data.clients) {
    if (!visibleProjects.has(client.id)) continue;
    const stage=projectStage(client.stage);
    const row=stageCounts.get(stage)!;
    row.count++;
    if (isClosed(client.stage)) continue;
    teamRows.get(teamOf(client.owner))!.projects++;
    const entry=stageEntry.get(client.id);
    if (entry?.stage===stage) {
      row.days+=Math.max(0,(appointmentTime(today)-appointmentTime(manilaDay(new Date(entry.at))))/day);
      row.tracked++;
    }
  }
  for (const task of data.tasks) {
    const client=clientsById.get(task.client_id);
    if (task.status==='Done' || !client || !matchesLocation(client.address) || !matchesTeam(task.assignee)) continue;
    const row=teamRows.get(teamOf(task.assignee))!;
    row.tasks++;
    const due=task.next_check ?? task.due_date;
    if (due && due<today) row.overdue++;
  }

  const quotes=new Map<string,string>();
  for (const item of history?.sent ?? []) {
    if (visibleProjects.has(item.clientId) && !quotes.has(item.quotationId)) quotes.set(item.quotationId,item.at);
  }
  const quotationsSent=[...quotes.values()].filter(inRange);
  const installationsCompleted=[...installationDates].filter(([clientId,at])=>visibleProjects.has(clientId) && inRange(at)).map(([,at])=>at);
  const calendarRows=new Map((directory?.calendars ?? []).map(calendar=>[calendar.id,{...calendar,appointments:0,clients:new Set<string>()}]));
  const calendarClients=new Set<string>();
  const seenAppointments=new Set<string>();
  for (const card of directory?.cards ?? []) {
    if (!matchesTeam(card.owner)) continue;
    const clientKey=clientIdSearchKey(card.isb);
    for (const visit of card.visits) {
      const calendar=visit.calendar_id && calendarRows.get(visit.calendar_id);
      const key=visit.calendar_id+':'+(visit.teamup_id || visit.id);
      if (!calendar || visit.cancelled || !inRange(visit.start) || !matchesLocation(card.address || visit.location || '') || seenAppointments.has(key)) continue;
      seenAppointments.add(key);
      calendar.appointments++;
      calendar.clients.add(clientKey);
      calendarClients.add(clientKey);
    }
  }
  return {
    inquiries:inquiries.length,projectsFromInquiries,linkedRate:inquiries.length?linked.length/inquiries.length:null,
    sourceCounts:[...sourceCounts].sort((a,b)=>b[1]-a[1] || a[0].localeCompare(b[0])),
    quotationsSent:quotationsSent.length,installationsCompleted:installationsCompleted.length,
    trend:activityTrend(first,end,{inquiries:inquiries.map(inquiry=>inquiry.created_at),quotationsSent,installationsCompleted}),
    teams,stages:stageRows.map(({stage,count,days,tracked})=>({stage,count,averageDays:tracked?days/tracked:null})),
    calendars:[...calendarRows.values()].map(({id,name,appointments,clients})=>({id,name,appointments,clients:clients.size})),
    calendarClientCount:calendarClients.size,calendarAppointmentCount:seenAppointments.size
  };
}
