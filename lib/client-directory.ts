import {stages,type Client} from './model';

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
  note:string|null; visit_start:string|null;
};
export const isClosed = (stage:DirectoryCard['stage']) => stage==='Closed Won' || stage==='Closed Lost';
export const searchText = (value:string) => value.normalize('NFD').replace(/\p{Diacritic}/gu,'').trim().toLowerCase();

export function filterCards(cards:DirectoryCard[],query:string,stage:string,calendar:string,owner:string) {
  const search=searchText(query);
  return cards.filter(card=>
    (stage==='all' || (stage==='active' && !isClosed(card.stage))
      || (stage==='unconfirmed' && card.stage===null) || card.stage===stage)
    && (!calendar || card.visits.some(visit=>visit.calendar_id===calendar))
    && (!owner || (owner==='unassigned' ? !card.owner : card.owner===owner))
    && [card.isb,card.name,card.address].some(value=>searchText(value).includes(search)));
}

export const appointmentTime = (value:string) => Date.parse(value.length===10?value+'T00:00:00+08:00':value);
export const isUpcoming = (visit:DirectoryVisit,now=Date.now()) =>
  !visit.cancelled && appointmentTime(visit.start)+(visit.all_day?86400000:0)>now;

export function nextVisit(visits:DirectoryVisit[],now=Date.now()) {
  return visits.filter(visit=>isUpcoming(visit,now)).sort((a,b)=>appointmentTime(a.start)-appointmentTime(b.start))[0];
}

export function progressSteps(stage:DirectoryCard['stage'],milestones:Milestone[]) {
  const steps=[...stages.slice(0,5),isClosed(stage)?stage!:'Closed Won or Closed Lost'];
  const current=stage===null?-1:isClosed(stage)?5:stages.indexOf(stage);
  return steps.map((label,index)=>{
    const milestone=milestones.find(moment=>moment.stage===label);
    const state=index===current?'current':index>current?'upcoming':
      label==='Follow-up Visit' && !milestone?'skipped':'complete';
    return {label,state,milestone};
  });
}
