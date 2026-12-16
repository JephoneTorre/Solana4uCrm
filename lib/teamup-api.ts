export type TeamupRequest = {
  operation:'list'|'changes'|'configuration'|'subcalendars'|'descriptionUpload'|'lookup'|'get'|'create'|'update'|'delete';
  id?:string|null; start_day?:string; end_day?:string; changed_since?:number;
  event?:Record<string,unknown>;
};

export const directTeamup = () => process.env.TEAMUP_TRANSPORT==='direct';

// Teamup's published palette, indexed by the color ID returned by its API.
const teamupColors = [
  undefined, '#f2665b', '#cf2424', '#a01a1a', '#7e3838', '#ca7609', '#f16c20', '#f58a4b',
  '#d2b53b', '#d96fbf', '#b84e9d', '#9d3283', '#7a0f60', '#542382', '#7742a9', '#8763ca',
  '#b586e2', '#668cb3', '#4770d8', '#2951b9', '#133897', '#1a5173', '#1a699c', '#0080a6',
  '#4aaace', '#88b347', '#5a8121', '#2d850e', '#176413', '#0f4c30', '#386651', '#00855b',
  '#4fb5a1', '#553711', '#724f22', '#9c6013', '#f6c811', '#ce1212', '#b20d47', '#d8135a',
  '#e81f78', '#f5699a', '#5c1c1c', '#a55757', '#c37070', '#000000', '#383838', '#757575', '#a3a3a3',
];

export function teamupColor(value:unknown) {
  if (typeof value==='number' && Number.isInteger(value)) return teamupColors[value];
  if (typeof value==='string' && /^\d{1,2}$/.test(value)) return teamupColors[Number(value)];
  if (typeof value==='string' && /^#?[a-f\d]{6}$/i.test(value)) return '#'+value.replace(/^#/,'').toLowerCase();
}

export async function requestTeamup(calendar:string,token:string,input:TeamupRequest,send=fetch) {
  const {operation,event}=input;
  const byId=['get','update','delete'].includes(operation);
  if (!/^[A-Za-z0-9]+$/.test(calendar) || (byId && !input.id)) throw new Error('Invalid Teamup request configuration.');
  const path=operation==='descriptionUpload'?'/attachments/uploadurl':
    operation==='subcalendars' || operation==='configuration'?'/'+operation:'/events'+(byId?'/'+encodeURIComponent(input.id!):'');
  const url=new URL('https://api.teamup.com/'+calendar+path);
  const methods:Partial<Record<TeamupRequest['operation'],string>>={create:'POST',update:'PUT',delete:'DELETE'};
  const method=methods[operation] ?? 'GET';
  const hasBody=method==='POST' || method==='PUT';
  if (!['configuration','subcalendars','descriptionUpload','delete'].includes(operation)) {
    url.searchParams.set('format','html');
    url.searchParams.set('tz','Asia/Manila');
  }
  if (hasBody) url.searchParams.set('inputFormat','html');
  if (operation==='list' || operation==='lookup') {
    if (!input.start_day || !input.end_day) throw new Error('Teamup event range required.');
    url.searchParams.set('startDate',input.start_day);
    url.searchParams.set('endDate',input.end_day);
  }
  if (operation==='changes') {
    if (!Number.isSafeInteger(input.changed_since)) throw new Error('Teamup change timestamp required.');
    url.searchParams.set('modifiedSince',String(input.changed_since));
  }
  if (operation==='delete') {
    if (typeof event?.version!=='string' || !event.version) throw new Error('Teamup event version required.');
    url.searchParams.set('version',event.version);
  }
  let response:Response;
  try {
    response=await send(url,{method,headers:{Accept:'application/json','Teamup-Token':token,
      ...(hasBody?{'Content-Type':'application/json'}:{})},body:hasBody?JSON.stringify(event):undefined,
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});
  } catch {
    throw new Error('Teamup request could not be confirmed.');
  }
  const body=await response.json().catch(()=>undefined);
  if (operation==='descriptionUpload') return {status:response.status,body,uploadLocation:response.headers.get('location') ?? undefined};
  return {status:response.status,body};
}
