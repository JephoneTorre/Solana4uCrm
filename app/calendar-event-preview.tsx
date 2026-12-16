'use client';

import {useCallback,useEffect,useId,useLayoutEffect,useRef,useState,type ComponentProps,type CSSProperties} from 'react';
import {createPortal} from 'react-dom';
import {CalendarDays,Clock3,MapPin,UserRound} from 'lucide-react';
import type {CalendarEvent} from '../lib/calendar-model';
import {eventSpan} from './calendar-event-dialog';

type PreviewTarget={eventId:string;key:string;anchor:HTMLButtonElement};
type PreviewHandlers=Pick<ComponentProps<'button'>,'onPointerEnter'|'onPointerLeave'|'onFocus'|'onBlur'|'aria-describedby'>;

export function useCalendarEventPreview() {
  const id=useId();
  const [target,setTarget]=useState<PreviewTarget>();
  const showTimer=useRef<ReturnType<typeof setTimeout>>(undefined);
  const hideTimer=useRef<ReturnType<typeof setTimeout>>(undefined);
  const dismiss=useCallback(()=>{
    clearTimeout(showTimer.current);
    clearTimeout(hideTimer.current);
    setTarget(undefined);
  },[]);

  useEffect(()=>()=>{clearTimeout(showTimer.current);clearTimeout(hideTimer.current);},[]);
  useEffect(()=>{
    if (!target) return;
    const escape=(event:KeyboardEvent)=>{if (event.key==='Escape') dismiss();};
    window.addEventListener('keydown',escape);
    window.addEventListener('scroll',dismiss,true);
    window.addEventListener('resize',dismiss);
    return ()=>{
      window.removeEventListener('keydown',escape);
      window.removeEventListener('scroll',dismiss,true);
      window.removeEventListener('resize',dismiss);
    };
  },[target,dismiss]);

  function show(eventId:string,key:string,anchor:HTMLButtonElement) {
    clearTimeout(hideTimer.current);
    clearTimeout(showTimer.current);
    if (target?.anchor===anchor) return;
    setTarget(undefined);
    showTimer.current=setTimeout(()=>{if(anchor.isConnected) setTarget({eventId,key,anchor});},220);
  }

  function leave() {
    clearTimeout(showTimer.current);
    clearTimeout(hideTimer.current);
    hideTimer.current=setTimeout(dismiss,140);
  }

  function handlers(eventId:string,key:string):PreviewHandlers {
    return {
      'aria-describedby':target?.key===key?id:undefined,
      onPointerEnter:event=>{if (event.pointerType==='mouse') show(eventId,key,event.currentTarget);},
      onPointerLeave:event=>{if (event.pointerType==='mouse') leave();},
      onFocus:event=>{if (event.currentTarget.matches(':focus-visible')) show(eventId,key,event.currentTarget);},
      onBlur:leave
    };
  }

  return {id,target,dismiss,handlers,leave,keepOpen:()=>clearTimeout(hideTimer.current)};
}

export function CalendarEventPreview({event,calendar,isb,id,anchor,colors,keepOpen,leave}:{
  event:CalendarEvent;calendar?:string;isb?:string;id:string;anchor:HTMLButtonElement;colors:CSSProperties;keepOpen:()=>void;leave:()=>void;
}) {
  const card=useRef<HTMLElement>(null);
  const [position,setPosition]=useState<{top:number;left:number}>();

  useLayoutEffect(()=>{
    if (!card.current) return;
    const gap=8,edge=12;
    const bounds=anchor.getBoundingClientRect();
    const {width,height}=card.current.getBoundingClientRect();
    const right=window.innerWidth-edge-width;
    const bottom=window.innerHeight-edge-height;
    const beside=bounds.right+gap<=right || bounds.left-gap-width>=edge;
    const left=bounds.right+gap<=right?bounds.right+gap:beside?bounds.left-gap-width:bounds.left;
    const top=beside?bounds.top:bounds.bottom+gap<=bottom?bounds.bottom+gap:bounds.top-gap-height;
    setPosition({left:Math.max(edge,Math.min(left,right)),top:Math.max(edge,Math.min(top,bottom))});
  },[anchor,event,calendar,isb]);

  const {details}=event;
  return createPortal(<aside className="calendar-event-preview" role="tooltip" id={id} ref={card}
    style={{...colors,...(position ?? {visibility:'hidden'})}} onPointerEnter={keepOpen} onPointerLeave={leave}>
    <div className="calendar-event-preview-header">
      <strong>{details.title || 'Untitled event'}</strong>
      <span className={'badge '+(event.cancelled || event.sync_status==='Failed'?'negative':event.sync_status==='Pending'?'warning':'positive')}>
        {event.cancelled?'Cancelled':event.sync_status}
      </span>
    </div>
    <ul className="calendar-event-preview-details">
      <li><Clock3 size={15} aria-hidden="true"/><span>{eventSpan(details)}</span></li>
      {(calendar || isb) && <li><CalendarDays size={15} aria-hidden="true"/><span>{[calendar,isb].filter(Boolean).join(' · ')}</span></li>}
      {details.who && <li><UserRound size={15} aria-hidden="true"/><span>{details.who}</span></li>}
      {details.location && <li><MapPin size={15} aria-hidden="true"/><span>{details.location}</span></li>}
    </ul>
    {details.notes && <p className="calendar-event-preview-notes">
      {details.notes.length>300?details.notes.slice(0,297).trimEnd()+'…':details.notes}
    </p>}
  </aside>,document.body);
}
