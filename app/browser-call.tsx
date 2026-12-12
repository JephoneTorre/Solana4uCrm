'use client';
import {useEffect,useRef,useState} from 'react';
import type {Device} from '@twilio/voice-sdk';
import {Phone,PhoneOff} from 'lucide-react';
import {api,ApiError} from './forms';
import {Dialog} from './workspace-ui';

type Attempt={device?:Device};
type Phase='Connecting'|'Ringing'|'In call'|'Call ended'|'Call failed';

export function BrowserCall({id,name,phone}:{id:string;name:string;phone:string}) {
  const active=useRef<Attempt|null>(null);
  const [phase,setPhase]=useState<Phase|null>(null);
  const [error,setError]=useState('');

  useEffect(()=>()=>{
    const attempt=active.current;
    active.current=null;
    attempt?.device?.destroy();
  },[]);

  function finish(next:Phase|null) {
    const attempt=active.current;
    active.current=null;
    attempt?.device?.destroy();
    setPhase(next);
  }

  async function dial() {
    if (active.current) return;
    const attempt:Attempt={};
    active.current=attempt;
    setPhase('Connecting');
    setError('');

    const fail=(message:string)=>{
      if (active.current!==attempt) return;
      setError(message);
      finish('Call failed');
    };
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        fail('Open the CRM over HTTPS in a browser that supports microphone access.');
        return;
      }
      const [{Device},{token,intent}]=await Promise.all([
        import('@twilio/voice-sdk'),api<{token:string;intent:string}>(`clients/${id}/call`,{})
      ]);
      if (active.current!==attempt) return;
      const device=new Device(token);
      attempt.device=device;
      const voiceError=(issue:{code?:number})=>fail(issue.code===31401
        ? 'Allow microphone access in your browser and try again.' : 'The browser call could not connect. Try again.');
      device.on('error',voiceError);
      const call=await device.connect({params:{Intent:intent}});
      if (active.current!==attempt) {call.disconnect();return;}
      call.on('error',voiceError);
      const ended=()=>{if (active.current===attempt) finish('Call ended');};
      call.on('disconnect',ended);
      call.on('cancel',ended);
      call.on('reject',ended);
      const change=(next:Phase)=>{if (active.current===attempt) setPhase(next);};
      call.on('ringing',()=>change('Ringing'));
      call.on('accept',()=>change('In call'));
      if (call.status()==='closed') ended();
      else if (call.status()==='open') change('In call');
      else if (call.status()==='ringing') change('Ringing');
    } catch(issue) {
      if (issue instanceof ApiError) fail(issue.message);
      else if (issue instanceof Error && issue.name==='NotAllowedError') fail('Allow microphone access in your browser and try again.');
      else fail('The browser call could not connect. Try again.');
    }
  }

  const finished=phase==='Call ended' || phase==='Call failed';
  return <>
    <button type="button" onClick={()=>void dial()}><Phone size={16} aria-hidden="true"/>Call client</button>
    {phase && <Dialog title={`Call ${name}`} close={()=>finish(null)}>
      <p>{phone}</p>
      <p role="status">{phase}</p>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        {finished ? <button type="button" onClick={()=>finish(null)}>Close</button> :
          <button type="button" onClick={()=>finish('Call ended')}><PhoneOff size={16} aria-hidden="true"/>End call</button>}
      </div>
    </Dialog>}
  </>;
}
