import {projectStage,projectStages,type Client} from './model';

export type DirectoryVisit = {
  id:string; calendar_id:string|null; teamup_id:string|null; title:string; start:string;
  all_day:boolean; location:string; employee:string; cancelled:boolean; inferred:boolean;
};
export type DirectoryCard = Pick<Client,'isb'|'name'|'address'|'owner'|'next_action'> & {
  id:string|null; stage:Client['stage']|null; visits:DirectoryVisit[];
};
export type Directory = {calendars:{id:string;name:string}[];cards:DirectoryCard[]};
export type Milestone = {
  date:string; employee:string|null; stage:Client['stage']|null; label:string;
  note:string|null; visit_start:string|null; source?:'teamup';
};
export const isClosed = (stage:DirectoryCard['stage']) => stage==='Project Complete' || stage==='Closed Lost';
export const searchText = (value:string) => value.normalize('NFD').replace(/\p{Diacritic}/gu,'').trim().toLowerCase();
export const clientIdSearchKey = (value:string) => value.trim().toLowerCase().replace(/^asb_(?=[0-9]*$)/,'asb-');

export function filterCards(cards:DirectoryCard[],query:string,stage:string,calendar:string,owner:string) {
  const search=searchText(query);
  const idQuery=clientIdSearchKey(query);
  return cards.filter(card=>
    (stage==='all' || (stage==='active' && !isClosed(card.stage))
      || (card.stage===null ? stage==='no-stage' : projectStage(card.stage)===stage))
    && (!calendar || card.visits.some(visit=>visit.calendar_id===calendar))
    && (!owner || (owner==='unassigned' ? !card.owner : card.owner===owner))
    && (clientIdSearchKey(card.isb).includes(idQuery)
      || [card.name,card.address].some(value=>searchText(value).includes(search))));
}

export const appointmentTime = (value:string) => Date.parse(value.length===10?value+'T00:00:00+08:00':value);
export const isUpcoming = (visit:DirectoryVisit,now=Date.now()) =>
  !visit.cancelled && appointmentTime(visit.start)+(visit.all_day?86400000:0)>now;

export function nextVisit(visits:DirectoryVisit[],now=Date.now()) {
  return visits.filter(visit=>isUpcoming(visit,now)).sort((a,b)=>appointmentTime(a.start)-appointmentTime(b.start))[0];
}

export function progressSteps(stage:DirectoryCard['stage'],milestones:Milestone[],requested?:boolean|null) {
  const currentStage=stage===null?null:projectStage(stage);
  const steps=projectStages.filter(step=>{
    if (currentStage==='Closed Lost') return projectStages.indexOf(step)<4 || step==='Closed Lost';
    if (step==='Net Metering') return requested!==false;
    return step!=='Closed Lost';
  });
  const reached=currentStage==='Closed Lost'
    ? Math.max(-1,...milestones.flatMap(entry=>entry.stage && entry.stage!=='Closed Lost' ? [steps.indexOf(projectStage(entry.stage))] : []))
    : -1;
  return steps.map((label,index)=>{
    const milestone=milestones.find(moment=>moment.stage && projectStage(moment.stage)===label);
    const state=label===currentStage?'current':currentStage==='Closed Lost' ? (index<=reached?'complete':'skipped') :
      currentStage && index<steps.indexOf(currentStage)?'complete':'upcoming';
    return {label,state,milestone};
  });
}
