'use client';

import {useEffect,useRef,useState,type FormEvent} from 'react';
import {ArrowLeft,Download,MessageCircle,Paperclip,Send} from 'lucide-react';
import Image from 'next/image';
import type {Client,Employee} from '../lib/model';
import {canManageConversations,metaChannelNames,metaChannels,metaPageSize,metaReplyLimit,
  type FacebookHistoryBatch,type MetaChannel,type MetaMessage,type MetaPage,type MetaReplyStatus,type MetaThread} from '../lib/meta-conversations-model';
import {api,type IntakeSeed} from './forms';
import type {FacebookAttachmentSummary} from '../lib/facebook-attachments';
import styles from './conversations-workspace.module.css';

const clock=new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const dayLabel=new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',year:'numeric',month:'long',day:'numeric'});
const messageClock=new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',hour:'numeric',minute:'2-digit'});
const threadName=(thread:MetaThread)=>thread.client_name || thread.contact_name || 'Customer '+thread.contact_id.slice(-6);

function useConversationPage<T>(path:string,revision:number) {
  const [state,setState]=useState<{path:string;data?:MetaPage<T>;error?:string}>();
  useEffect(()=>{
    let active=true;
    let request=0;
    async function load() {
      if (document.hidden) return;
      const incoming=++request;
      try {
        const data=await api<MetaPage<T>>(path);
        if (active && incoming===request) setState({path,data});
      } catch (issue) {
        const error=(issue as Error).message;
        if (active && incoming===request) setState(previous=>({path,error,data:previous?.path===path?previous.data:undefined}));
      }
    }
    void load();
    const timer=window.setInterval(load,15000);
    window.addEventListener('focus',load);
    return ()=>{active=false;window.clearInterval(timer);window.removeEventListener('focus',load);};
  },[path,revision]);
  return state?.path===path?state:undefined;
}

export function ConversationsWorkspace({clients,employees,demo,createInquiry}:{
  clients:Client[];employees:Employee[];demo:boolean;createInquiry?:(seed:IntakeSeed)=>void
}) {
  const [channel,setChannel]=useState<MetaChannel|''>('');
  const [draftSearch,setDraftSearch]=useState('');
  const [search,setSearch]=useState('');
  const [page,setPage]=useState(0);
  const [selected,setSelected]=useState<MetaThread>();
  const [revision,setRevision]=useState(0);
  const openedThread=useRef<HTMLButtonElement>(null);
  const params=new URLSearchParams({offset:String(page*metaPageSize),q:search});
  if (channel) params.set('channel',channel);
  const state=useConversationPage<MetaThread>('conversations?'+params,revision);
  const threads=state?.data?.items ?? [];
  const selectedThread=threads.find(thread=>thread.id===selected?.id) ?? selected;
  const facebookPages=state?.data?.facebookImportPages;

  return <div className={styles.workspace}>
    {demo && <p className="notice">Sample conversations. Replies stay in the demo.</p>}
    {!demo && state?.data && !state.data.connected.length && <p className="notice">No Meta channels are configured. Connect a business account to receive messages.</p>}
    {!!facebookPages?.length && <ImportFacebookHistory pages={facebookPages} onChange={()=>setRevision(previous=>previous+1)}/>}
    <div className={styles.columns} data-thread-open={Boolean(selectedThread)}>
      <section className={'panel '+styles.listPanel} aria-label="Conversation list">
        <form className={styles.filters} onSubmit={event=>{event.preventDefault();setSearch(draftSearch.trim());setPage(0);}}>
          <label>Channel<select value={channel} onChange={event=>{setChannel(event.target.value as MetaChannel|'');setPage(0);}}>
            <option value="">All channels</option>
            {metaChannels.map(item=><option key={item} value={item}>{metaChannelNames[item]}</option>)}
          </select></label>
          <label>Find conversations<input type="search" value={draftSearch} maxLength={120} onChange={event=>setDraftSearch(event.target.value)}/></label>
          <button type="submit">Search</button>
        </form>
        {state?.error && <p className="notice error" role="alert">{state.error}</p>}
        {!state && <p className="empty" role="status">Loading conversations…</p>}
        {state?.data && !threads.length && <p className="empty">No conversations found.</p>}
        {threads.length>0 && <ul className={styles.list}>
          {threads.map(thread=><li key={thread.id}>
            <button type="button" className={styles.thread} aria-pressed={thread.id===selectedThread?.id} onClick={event=>{
              openedThread.current=event.currentTarget;
              setSelected(thread);
            }}>
              <span className={styles.threadTop}><strong>{threadName(thread)}</strong>
                {thread.unread && <span className={styles.unread}>Unread</span>}
              </span>
              <small>{metaChannelNames[thread.channel]} · {clock.format(new Date(thread.last_message_at))}</small>
              <span className={styles.preview}>{thread.preview}</span>
            </button>
          </li>)}
        </ul>}
        {(page>0 || state?.data?.more) && <div className={styles.pagination}>
          <button className="compact" disabled={page===0} onClick={()=>setPage(previous=>previous-1)}>Previous</button>
          <button className="compact" disabled={!state?.data?.more} onClick={()=>setPage(previous=>previous+1)}>Next</button>
        </div>}
      </section>
      {selectedThread ? <Conversation key={selectedThread.id} thread={selectedThread} clients={clients} employees={employees}
        createInquiry={createInquiry} close={()=>{
          setSelected(undefined);
          requestAnimationFrame(()=>openedThread.current?.focus());
        }} refresh={()=>setRevision(previous=>previous+1)}/> :
        <section className={styles.placeholder}><MessageCircle size={26} aria-hidden="true"/><p>Select a conversation to read messages.</p></section>}
    </div>
  </div>;
}

function ImportFacebookHistory({pages,onChange}:{pages:string[];onChange:()=>void}) {
  const [account,setAccount]=useState(pages[0]);
  const [busy,setBusy]=useState(false);
  const [cursor,setCursor]=useState<string|null>(null);
  const [processed,setProcessed]=useState(0);
  const [finished,setFinished]=useState(false);
  const [error,setError]=useState('');
  const pause=useRef(false);
  useEffect(()=>()=>{pause.current=true;},[]);

  async function run() {
    setBusy(true);
    setFinished(false);
    setError('');
    pause.current=false;
    let next=cursor;
    if (!next) setProcessed(0);
    try {
      do {
        const result=await api<FacebookHistoryBatch>('conversations',{op:'import_facebook_history',account_id:account,cursor:next});
        next=result.cursor;
        setCursor(next);
        setProcessed(total=>total+result.processed);
        if (result.processed) onChange();
      } while (next && !pause.current);
      setFinished(!next);
    } catch (issue) {setError((issue as Error).message);}
    finally {setBusy(false);}
  }

  return <div className={styles.history}>
    {pages.length>1 && <label>Facebook Page<select value={account} disabled={busy} onChange={event=>{
      setAccount(event.target.value);setCursor(null);setProcessed(0);setFinished(false);setError('');
    }}>
      {pages.map(page=><option key={page} value={page}>Page {page}</option>)}
    </select></label>}
    <button type="button" onClick={()=>void run()} disabled={busy}>
      <Download size={16} aria-hidden="true"/>{cursor?'Resume Facebook history import':'Import Facebook history'}
    </button>
    {busy && <button type="button" onClick={()=>{pause.current=true;}}>Pause after current batch</button>}
    {(busy || finished || processed>0) && <p role="status" className="muted">
      {finished?'Import complete.':busy?'Importing history…':'Import paused.'} {processed.toLocaleString()} messages processed.
    </p>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}

function Conversation({thread,clients,employees,refresh,createInquiry,close}:{
  thread:MetaThread;clients:Client[];employees:Employee[];refresh:()=>void;createInquiry?:(seed:IntakeSeed)=>void;close:()=>void
}) {
  const [page,setPage]=useState(0);
  const [revision,setRevision]=useState(0);
  const [draft,setDraft]=useState('');
  const [busy,setBusy]=useState(false);
  const [feedback,setFeedback]=useState<{text:string;error?:boolean}>();
  const transcript=useRef<HTMLDivElement>(null);
  const backButton=useRef<HTMLButtonElement>(null);
  const nearBottom=useRef(true);
  const attempt=useRef<{id:string;text:string}|null>(null);
  const state=useConversationPage<MetaMessage>('conversations?thread='+thread.id+'&offset='+page*metaPageSize,revision);
  const latest=state?.data?.items[0]?.id;
  const replyOpen=!!thread.last_inbound_at && Date.now()-Date.parse(thread.last_inbound_at)<24*60*60*1000;
  const latestMessage=page===0?state?.data?.items.find(message=>!message.outgoing && message.body):undefined;
  useEffect(()=>{
    if (page===0 && nearBottom.current && transcript.current) transcript.current.scrollTop=transcript.current.scrollHeight;
  },[page,latest]);
  useEffect(()=>{
    if (window.matchMedia('(max-width: 800px)').matches) backButton.current?.focus({preventScroll:true});
  },[]);
  const ordered=[...(state?.data?.items ?? [])].reverse();

  async function update(op:'assign'|'link'|'read',value?:string) {
    setBusy(true);
    setFeedback(undefined);
    try {
      await api('conversations',op==='read'
        ? {id:thread.id,op,seen_at:thread.last_inbound_at}
        : {id:thread.id,op,selection:value || null});
      refresh();
    } catch (issue) {setFeedback({text:(issue as Error).message,error:true});}
    finally {setBusy(false);}
  }

  async function reply(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft.trim() || busy) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      const text=draft.trim();
      if (attempt.current?.text!==text) attempt.current={id:crypto.randomUUID(),text};
      const result=await api<{status:MetaReplyStatus}>('conversations',{op:'reply',id:thread.id,request_id:attempt.current.id,text});
      attempt.current=null;
      if (result.status==='failed') setFeedback({text:'Meta rejected the reply. Check the channel connection or reply permissions before trying again.',error:true});
      else {
        setDraft('');
        setFeedback({text:result.status==='sent'?'Reply submitted to the channel.':'Sending could not be confirmed. Check the conversation in Meta before sending again.'});
        setPage(0);
        setRevision(previous=>previous+1);
        refresh();
      }
    } catch (issue) {
      setFeedback({text:(issue as Error).message,error:true});
    } finally {setBusy(false);}
  }

  return <section className={'panel '+styles.conversation} aria-label="Selected conversation">
    <header className={styles.header}>
      <button type="button" ref={backButton} className={styles.mobileBack+' compact'} onClick={close}><ArrowLeft size={16} aria-hidden="true"/>Conversations</button>
      <div><h2>{threadName(thread)}</h2><p className="muted">{metaChannelNames[thread.channel]}</p></div>
      <div className="actions">
        {createInquiry && !thread.client_id && latestMessage && <button type="button" className="compact" onClick={()=>createInquiry({
          source:thread.channel==='facebook'?'Messenger':thread.channel==='instagram'?'Instagram':'WhatsApp',
          name:thread.contact_name ?? '',raw:latestMessage.body
        })}>Create inquiry</button>}
        {thread.unread && <button type="button" className="compact" disabled={busy} onClick={()=>void update('read')}>Mark as read</button>}
      </div>
    </header>
    <div className={styles.details}>
      <label>Assigned to<select value={thread.assignee ?? ''} disabled={busy} onChange={event=>void update('assign',event.target.value)}>
        <option value="">Unassigned</option>
        {employees.filter(person=>canManageConversations(person) || person.id===thread.assignee).map(person=><option key={person.id} value={person.id}>{person.name}</option>)}
      </select></label>
      <label>Linked client<select value={thread.client_id ?? ''} disabled={busy} onChange={event=>void update('link',event.target.value)}>
        <option value="">Select a client</option>
        {clients.map(client=><option key={client.id} value={client.id}>{client.isb} · {client.name}</option>)}
      </select></label>
    </div>
    {(page>0 || state?.data?.more) && <div className={styles.pagination}>
      <button className="compact" disabled={!state?.data?.more} onClick={()=>setPage(previous=>previous+1)}>Older messages</button>
      {page>0 && <button className="compact" onClick={()=>{nearBottom.current=true;setPage(previous=>previous-1);}}>Newer messages</button>}
    </div>}
    <div className={styles.transcript} ref={transcript} tabIndex={0} role="log" aria-label="Messages" onScroll={event=>{
      const area=event.currentTarget;
      nearBottom.current=area.scrollHeight-area.scrollTop-area.clientHeight<80;
    }}>
      {state?.error && <p role="alert" className="error">{state.error}</p>}
      {!state && <p role="status" className="muted">Loading messages…</p>}
      {ordered.map((message,index)=>{
        const stamp=new Date(message.sent_at);
        const day=dayLabel.format(stamp);
        return <div key={message.id} className={styles.messageRow}>
          {(index===0 || dayLabel.format(new Date(ordered[index-1].sent_at))!==day) && <p className={styles.dateDivider}>{day}</p>}
          <div className={styles.message} data-outgoing={message.outgoing}>
            {message.body && <p>{message.body}</p>}
            {message.has_attachment && (thread.channel==='facebook' ? <FacebookAttachments messageId={message.id}/> :
              <p><em>Attachment available in {metaChannelNames[thread.channel]}</em></p>)}
            <small>{message.outgoing?'Business':'Customer'} · <time dateTime={message.sent_at}>{messageClock.format(stamp)}</time></small>
          </div>
        </div>;
      })}
    </div>
    {feedback && <p className={styles.feedback+(feedback.error?' error':'')} role={feedback.error?'alert':'status'}>{feedback.text}</p>}
    {replyOpen ? <form className={styles.composer} onSubmit={reply}>
      <label>Reply<textarea rows={2} value={draft} maxLength={metaReplyLimit} disabled={busy} onChange={event=>setDraft(event.target.value)}/></label>
      <button type="submit" className="primary" disabled={busy || !draft.trim()}><Send size={16} aria-hidden="true"/>Send</button>
    </form> : <p className={styles.feedback}>The standard reply window is closed. Check available reply options in {metaChannelNames[thread.channel]}.</p>}
  </section>;
}

function FacebookAttachments({messageId}:{messageId:string}) {
  const [attachments,setAttachments]=useState<FacebookAttachmentSummary[]>();
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const path='conversations/attachments/'+messageId;

  async function show() {
    setError('');
    setLoading(true);
    try {setAttachments((await api<{items:FacebookAttachmentSummary[]}>(path)).items);}
    catch (issue) {setError((issue as Error).message);}
    finally {setLoading(false);}
  }

  return <div className={styles.attachments}>
    {attachments ? attachments.length ? attachments.map(file=><FacebookAttachment key={file.id} file={file} base={'/api/'+path+'/'+encodeURIComponent(file.id)}/>) :
      <p className="muted">Facebook has no downloadable file for this message.</p> :
      <button className={'compact '+styles.attachmentButton} type="button" disabled={loading} onClick={()=>void show()}>
        <Paperclip size={14} aria-hidden="true"/>{loading?'Loading files…':'Show attachments'}
      </button>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>;
}

function FacebookAttachment({file,base}:{file:FacebookAttachmentSummary;base:string}) {
  const [previewFailed,setPreviewFailed]=useState(false);
  return <div className={styles.attachment}>
    {!previewFailed && file.kind==='image' && <Image unoptimized src={base+'?preview=1'} alt={file.name}
      width={360} height={240} onError={()=>setPreviewFailed(true)}/>}
    {!previewFailed && file.kind==='video' && <video controls preload="none" src={base} onError={()=>setPreviewFailed(true)}/>}
    {!previewFailed && file.kind==='audio' && <audio controls preload="none" src={base} onError={()=>setPreviewFailed(true)}/>}
    <a className="text-link" href={base+'?download=1'} download>
      <Download size={14} aria-hidden="true"/>{file.name}
    </a>
  </div>;
}
