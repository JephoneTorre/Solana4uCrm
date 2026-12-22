'use client';

import {useEffect,useId,useRef,useState,type FormEvent} from 'react';
import {Bot,MessageCircle,Send,X} from 'lucide-react';
import styles from './chat-widget.module.css';

export function ChatWidget() {
  const [open,setOpen]=useState(false);
  const [draft,setDraft]=useState('');
  const [messages,setMessages]=useState<string[]>([]);
  const panelId=useId();
  const titleId=useId();
  const launcher=useRef<HTMLButtonElement>(null);
  const closeButton=useRef<HTMLButtonElement>(null);
  const transcript=useRef<HTMLDivElement>(null);
  const input=useRef<HTMLInputElement>(null);

  useEffect(()=>{
    if (open) closeButton.current?.focus();
  },[open]);

  useEffect(()=>{
    const log=transcript.current;
    if (log) log.scrollTop=log.scrollHeight;
  },[open,messages.length]);

  function close() {
    setOpen(false);
    requestAnimationFrame(()=>launcher.current?.focus());
  }

  function send(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message=draft.trim();
    if (!message) return;
    setMessages(previous=>[...previous,message]);
    setDraft('');
    input.current?.focus();
  }

  return <div className={styles.widget} onKeyDown={event=>{
    if (event.key==='Escape' && open) {
      event.stopPropagation();
      close();
    }
  }}>
    <button ref={launcher} className={styles.launcher} type="button" hidden={open}
      aria-label="Open chat" aria-expanded={open} aria-controls={panelId} onClick={()=>setOpen(true)}>
      <MessageCircle size={25} aria-hidden="true"/>
    </button>

    <section id={panelId} className={styles.panel} role="dialog" aria-labelledby={titleId} hidden={!open}>
      <header className={styles.header}>
        <span className={styles.avatar}><Bot size={22} aria-hidden="true"/></span>
        <div>
          <h2 id={titleId}>Solana4U Assistant</h2>
          <small>Preview</small>
        </div>
        <button ref={closeButton} type="button" className={styles.close} aria-label="Close chat" onClick={close}>
          <X size={20} aria-hidden="true"/>
        </button>
      </header>

      <div ref={transcript} className={styles.transcript} role="log" aria-label="Chat messages" tabIndex={0}>
        <p className={styles.intro}>Try sending a message. It stays in this preview until you refresh or sign out.</p>
        {messages.map((message,index)=><p key={index} className={styles.message}>
          <span className="sr-only">You: </span>{message}
        </p>)}
      </div>

      <form className={styles.composer} onSubmit={send}>
        <input ref={input} aria-label="Message" placeholder="Type a message" maxLength={500}
          value={draft} onChange={event=>setDraft(event.target.value)}/>
        <button type="submit" className="primary" aria-label="Send message" disabled={!draft.trim()}>
          <Send size={18} aria-hidden="true"/>
        </button>
      </form>
    </section>
  </div>;
}
