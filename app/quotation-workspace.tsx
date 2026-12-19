'use client';

import {useEffect,useId,useRef,useState,type FormEvent} from 'react';
import {Calculator,ChevronDown,FileText,Plus,Printer,Trash2} from 'lucide-react';
import {filterCards,type DirectoryCard} from '../lib/client-directory';
import {manilaDay,type Client} from '../lib/model';
import {Field,write} from './forms';
import styles from './quotation-workspace.module.css';

type AddOn = {id:number;description:string;quantity:string;price:string};
type QuoteLine = {description:string;quantity:number;unitPriceCentavos:number};
type ClientChoice = Pick<DirectoryCard,'id'|'isb'|'name'>;
type QuotationDraft = {
  date:string;
  currency:'PHP';
  client:{id:string|null;isb:string|null;name:string;address:string};
  lines:QuoteLine[];
  totalCentavos:number;
};

const currency = new Intl.NumberFormat('en-PH',{style:'currency',currency:'PHP'});
const dateFormat = new Intl.DateTimeFormat('en-PH',{dateStyle:'long',timeZone:'Asia/Manila'});
const maxPrice = 999999999.99;
const maxQuantity = 999;
const money = (centavos:number) => currency.format(centavos/100);
const cents = (price:string) => Math.round(Number(price)*100);
const lineTotal = (line:QuoteLine) => line.quantity*line.unitPriceCentavos;
const clientLabel = (client:ClientChoice) => client.name ? `${client.isb} · ${client.name}` : client.isb;
const manualClientLabel = 'Enter client details manually';

function ClientPicker({clients,directoryError,selected,onSelect}:{
  clients?:DirectoryCard[];directoryError:string;selected:ClientChoice|null;onSelect:(client:DirectoryCard|null)=>void;
}) {
  const [open,setOpen] = useState(false);
  const [query,setQuery] = useState('');
  const id = useId();
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const firstResult = useRef<HTMLButtonElement>(null);
  const matchingClients = open ? filterCards(clients ?? [],query,'all','','') : [];

  useEffect(()=>{
    if (!open) return;
    search.current?.focus();
    function closeOnOutsidePress(event:PointerEvent) {
      if (event.target instanceof Node && !picker.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown',closeOnOutsidePress);
    return ()=>document.removeEventListener('pointerdown',closeOnOutsidePress);
  },[open]);

  function close() {
    trigger.current?.focus();
    setOpen(false);
  }

  function choose(client:DirectoryCard|null) {
    onSelect(client);
    close();
  }

  return <div ref={picker} className={`wide ${styles.picker}`} onBlur={event=>{
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={event=>{
    if (open && event.key==='Escape') {event.preventDefault();close();}
  }}>
    <span id={`${id}-label`}>CRM client</span>
    <button ref={trigger} type="button" className={styles.pickerTrigger} aria-expanded={open} aria-controls={`${id}-options`}
      aria-labelledby={`${id}-label ${id}-value`} onClick={()=>{
        if (!open) setQuery('');
        setOpen(!open);
      }}>
      <span id={`${id}-value`}>{selected ? clientLabel(selected) : manualClientLabel}</span>
      <ChevronDown size={16} aria-hidden="true"/>
    </button>
    <div id={`${id}-options`} className={styles.pickerOptions} hidden={!open}>
      {open && <>
        <input ref={search} type="search" aria-label="Search clients" placeholder="Name, client ID or site address" value={query}
          onChange={event=>{event.stopPropagation();setQuery(event.target.value);}}
          onKeyDown={event=>{
            if (event.key==='Enter') event.preventDefault();
            if (event.key==='ArrowDown') {event.preventDefault();firstResult.current?.focus();}
          }}/>
        {directoryError ? <p className="error" role="alert">{directoryError}</p> : <p className="muted" role="status">{
          !clients?'Loading clients…':matchingClients.length===0?'No clients found.':
            `${matchingClients.length} ${matchingClients.length===1?'client':'clients'}${query.trim()?' found':''}`
        }</p>}
        {matchingClients.length>0 && <ul className={styles.clientResults} aria-label="Matching clients">
          {matchingClients.map((client,index)=><li key={client.isb}>
            <button ref={index===0 ? firstResult : undefined} type="button" aria-current={client.isb===selected?.isb ? true : undefined}
              onClick={()=>choose(client)}>{clientLabel(client)}</button>
          </li>)}
        </ul>}
        <button className={styles.manualClient} ref={matchingClients.length===0 ? firstResult : undefined} type="button"
          aria-current={!selected ? true : undefined} onClick={()=>choose(null)}>{manualClientLabel}</button>
      </>}
    </div>
  </div>;
}

export function QuotationWorkspace({clients,directoryError,initialClient,canSave,onSave}:{
  clients?:DirectoryCard[];directoryError:string;initialClient?:Client;canSave:boolean;onSave:()=>Promise<void>;
}) {
  const [selectedClient,setSelectedClient] = useState<ClientChoice|null>(initialClient ?? null);
  const [name,setName] = useState(initialClient?.name ?? '');
  const [address,setAddress] = useState(initialClient?.address ?? '');
  const [packageName,setPackageName] = useState('');
  const [packagePrice,setPackagePrice] = useState('');
  const [addOns,setAddOns] = useState<AddOn[]>([]);
  const [draft,setDraft] = useState<QuotationDraft>();
  const [savedDraft,setSavedDraft] = useState<QuotationDraft>();
  const [saving,setSaving] = useState(false);
  const [saveError,setSaveError] = useState<{draft:QuotationDraft;message:string}>();
  const [error,setError] = useState('');
  const nextAddOn = useRef(0);
  const previewHeading = useRef<HTMLHeadingElement>(null);

  useEffect(()=>{
    if (draft) previewHeading.current?.focus();
  },[draft]);

  const lines:QuoteLine[] = [
    {description:packageName.trim(),quantity:1,unitPriceCentavos:cents(packagePrice)},
    ...addOns.map(item=>({description:item.description.trim(),quantity:Number(item.quantity),unitPriceCentavos:cents(item.price)}))
  ];
  const addOnTotal = lines.slice(1).reduce((sum,line)=>sum+lineTotal(line),0);
  const total = lines[0].unitPriceCentavos+addOnTotal;
  function selectClient(client:DirectoryCard|null) {
    setSelectedClient(client && {id:client.id,isb:client.isb,name:client.name});
    if (client) {
      setName(client.name);
      setAddress(client.address);
    }
    clearPreview();
  }

  function clearPreview() {
    setDraft(undefined);
    setError('');
  }

  function updateAddOn(id:number,changes:Partial<Omit<AddOn,'id'>>) {
    setAddOns(items=>items.map(item=>item.id===id?{...item,...changes}:item));
  }

  function createDraft(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || lines.some(line=>!line.description)) {
      setError('Enter a client name and a name for each package or item.');
      return;
    }
    if (!Number.isSafeInteger(total)) {
      setError('The quotation total is too large. Reduce the prices or quantities.');
      return;
    }
    setError('');
    setDraft({date:manilaDay(),currency:'PHP',client:{id:selectedClient?.id ?? null,isb:selectedClient?.isb ?? null,
      name:name.trim(),address:address.trim()},lines,totalCentavos:total});
  }

  async function saveDraft(quotation:QuotationDraft) {
    const client_id=quotation.client.id;
    if (!client_id || saving || savedDraft===quotation) return;
    const notes=quotation.lines.map(line=>`${line.description} × ${line.quantity} · ${money(lineTotal(line))}`).join('\n');
    setSaving(true);setSaveError(undefined);
    try {
      if (notes.length>4000) throw new Error('Shorten the item names before saving this quotation to the client.');
      await write({op:'proposal',client_id,title:quotation.lines[0].description,amount:quotation.totalCentavos/100,status:'Draft',notes});
      setSavedDraft(quotation);
      await onSave();
    } catch (issue) {setSaveError({draft:quotation,message:(issue as Error).message});}
    finally {setSaving(false);}
  }

  return <div className={styles.workspace}>
    <form className={styles.builder} onSubmit={createDraft} onChange={clearPreview}>
      <section className={`panel ${styles.panel}`} aria-labelledby="quote-client">
        <h2 id="quote-client">Client details</h2>
        <div className="form-grid">
          <ClientPicker clients={clients} directoryError={directoryError} selected={selectedClient} onSelect={selectClient}/>
          <Field title="Client name"><input required maxLength={200} value={name} onChange={event=>setName(event.target.value)}/></Field>
          <Field title="Site address"><input maxLength={400} value={address} onChange={event=>setAddress(event.target.value)}/></Field>
        </div>
      </section>

      <section className={`panel ${styles.panel}`} aria-labelledby="quote-package">
        <h2 id="quote-package"><Calculator size={19} aria-hidden="true"/>Package cost calculator</h2>
        <div className="form-grid">
          <Field title="Package name"><input required maxLength={160} value={packageName} onChange={event=>setPackageName(event.target.value)}/></Field>
          <Field title="Package price (PHP)"><input type="number" inputMode="decimal" min="0.01" max={maxPrice} step="0.01" required
            value={packagePrice} onChange={event=>setPackagePrice(event.target.value)}/></Field>
        </div>
        {addOns.map((item,index)=><fieldset className={styles.addOn} key={item.id}>
          <legend>Add-on {index+1}</legend>
          <Field title="Item name"><input required maxLength={160} value={item.description} onChange={event=>updateAddOn(item.id,{description:event.target.value})}/></Field>
          <Field title="Quantity"><input type="number" inputMode="numeric" required min="1" max={maxQuantity} step="1"
            value={item.quantity} onChange={event=>updateAddOn(item.id,{quantity:event.target.value})}/></Field>
          <Field title="Unit price (PHP)"><input type="number" inputMode="decimal" required min="0" max={maxPrice} step="0.01"
            value={item.price} onChange={event=>updateAddOn(item.id,{price:event.target.value})}/></Field>
          <button type="button" className="icon-button" aria-label={`Remove add-on ${index+1}`} onClick={()=>{
            setAddOns(items=>items.filter(row=>row.id!==item.id));
            clearPreview();
          }}><Trash2 size={16} aria-hidden="true"/></button>
        </fieldset>)}
        <div className="actions"><button type="button" onClick={()=>{
          const item = {id:nextAddOn.current++,description:'',quantity:'1',price:''};
          setAddOns(items=>[...items,item]);
          clearPreview();
        }}><Plus size={16} aria-hidden="true"/>Add item</button></div>
      </section>

      {error && <p role="alert" className="notice error">{error}</p>}
      <div className="actions"><button type="submit" className="primary"><FileText size={17} aria-hidden="true"/>Generate quotation</button></div>
    </form>

    {draft ? <section className={`panel ${styles.panel} ${styles.preview}`} aria-labelledby="quote-preview">
      <div className={styles.previewHeading}>
        <div><div className={styles.printBrand}>Solana4U</div><h2 id="quote-preview" tabIndex={-1} ref={previewHeading}>Quotation draft</h2>
          <p className="muted"><time dateTime={draft.date}>{dateFormat.format(new Date(draft.date+'T12:00:00+08:00'))}</time></p></div>
        <button type="button" className={`compact ${styles.printButton}`} onClick={()=>window.print()}><Printer size={16} aria-hidden="true"/>Print / Save PDF</button>
      </div>
      <div className={styles.recipient}><small>Prepared for</small><strong>{draft.client.name}</strong>
        {draft.client.isb && <span>{draft.client.isb}</span>}
        {draft.client.address && <span>{draft.client.address}</span>}
      </div>
      <div className={styles.table}>
        <table aria-label="Quotation items">
          <thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Amount</th></tr></thead>
          <tbody>{draft.lines.map((item,index)=><tr key={index}><td>{item.description}<small>{money(item.unitPriceCentavos)} each</small></td>
            <td>{item.quantity}</td><td>{money(lineTotal(item))}</td></tr>)}</tbody>
        </table>
      </div>
      <dl className={styles.totals}><div className={styles.grandTotal}><dt>Quotation total</dt><dd>{money(draft.totalCentavos)}</dd></div></dl>
      {canSave && draft.client.id && <div className={`actions ${styles.printButton}`}>
        {savedDraft===draft ? <p role="status">Quotation saved to the client record.</p> : <button type="button" className="primary" disabled={saving}
          onClick={()=>void saveDraft(draft)}>{saving?'Saving…':'Save to client record'}</button>}
        {saveError?.draft===draft && <p className="error" role="alert">{saveError.message}</p>}
      </div>}
    </section> : <section className={`panel ${styles.panel} ${styles.summary}`} aria-labelledby="quote-summary">
      <h2 id="quote-summary">Cost summary</h2>
      <dl className={styles.totals}>
        <div><dt>Package price</dt><dd>{money(lines[0].unitPriceCentavos)}</dd></div>
        <div><dt>Add-ons</dt><dd>{money(addOnTotal)}</dd></div>
        <div className={styles.grandTotal}><dt>Quotation total</dt><dd>{money(total)}</dd></div>
      </dl>
    </section>}
  </div>;
}
