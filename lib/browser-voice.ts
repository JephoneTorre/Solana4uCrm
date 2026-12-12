import twilio from 'twilio';
import {z} from 'zod';
import {clientBrowserPhone} from './model';
import {demo,HttpError,liveAdmin,type EmployeeSession} from './server';

const webhookPath='/api/voice/twiml';
const configuration=z.object({
  origin:z.url({protocol:/^https$/}),account:z.string().regex(/^AC[0-9a-f]{32}$/i),
  apiKey:z.string().regex(/^SK[0-9a-f]{32}$/i),apiSecret:z.string().min(1),
  authToken:z.string().min(1),app:z.string().regex(/^AP[0-9a-f]{32}$/i),
  callerId:z.string().regex(/^\+[1-9]\d{7,14}$/)
});

function voiceConfiguration() {
  if (demo() || process.env.CRM_BROWSER_VOICE_ENABLED!=='true') return;
  const parsed=configuration.safeParse({origin:process.env.PUBLIC_ORIGIN,account:process.env.TWILIO_ACCOUNT_SID,
    apiKey:process.env.TWILIO_API_KEY_SID,apiSecret:process.env.TWILIO_API_KEY_SECRET,
    authToken:process.env.TWILIO_AUTH_TOKEN,app:process.env.TWILIO_VOICE_APP_SID,callerId:process.env.TWILIO_VOICE_CALLER_ID});
  return parsed.data;
}

export const browserVoiceEnabled=()=>!!voiceConfiguration();

function requireVoice() {
  const config=voiceConfiguration();
  if (!config) throw new HttpError(503,'Browser calling is not configured.');
  return config;
}

export async function startBrowserCall(clientId:string,session:EmployeeSession) {
  const config=requireVoice();
  const client=await session.supabase!.from('clients').select('contact').eq('id',clientId).maybeSingle();
  if (client.error) throw client.error;
  if (!client.data) throw new HttpError(404,'Client unavailable.');
  const phone=clientBrowserPhone(client.data.contact);
  if (!phone) throw new HttpError(422,'Save a Philippine phone number for this client.');

  const {id}=session.employee;
  const {data,error}=await liveAdmin().rpc('issue_browser_call',{employee:id,phone});
  if (error?.code==='PGRST202') throw new HttpError(503,'Apply the browser calling database migration first.');
  if (error) throw error;

  const {AccessToken}=twilio.jwt;
  const token=new AccessToken(config.account,config.apiKey,config.apiSecret,{identity:id,ttl:300});
  token.addGrant(new AccessToken.VoiceGrant({outgoingApplicationSid:config.app}));
  return {token:token.toJwt(),intent:data};
}

export async function browserCallWebhook(req:Request) {
  const config=requireVoice();
  const signature=req.headers.get('x-twilio-signature') ?? '';
  const url=new URL(req.url);
  const target=new URL(webhookPath+url.search,config.origin).toString();
  if (!signature || !req.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
    throw new HttpError(403,'Invalid voice webhook.');
  }
  if (Number(req.headers.get('content-length'))>16000) throw new HttpError(413,'Request is too large.');
  const raw=await req.text();
  if (Buffer.byteLength(raw)>16000) throw new HttpError(413,'Request is too large.');
  const fields=new URLSearchParams(raw);
  const params=Object.fromEntries(fields);
  if (Array.from(fields).length!==Object.keys(params).length ||
    !twilio.validateRequest(config.authToken,signature,target,params) || params.AccountSid!==config.account) {
    throw new HttpError(403,'Invalid voice webhook.');
  }
  const response=new twilio.twiml.VoiceResponse();
  const employee=params.From?.startsWith('client:') ? params.From.slice(7) : '';
  const uuid=z.uuid();
  if (uuid.safeParse(employee).success && uuid.safeParse(params.Intent).success && /^CA[0-9a-f]{32}$/i.test(params.CallSid ?? '')) {
    const {data,error}=await liveAdmin().rpc('claim_browser_call',{intent:params.Intent,employee,call_sid:params.CallSid});
    if (error) throw error;
    if (typeof data==='string' && clientBrowserPhone(data)===data) {
      response.dial({callerId:config.callerId,answerOnBridge:true,timeout:30}).number(data);
    } else response.hangup();
  } else response.hangup();
  return new Response(response.toString(),{headers:{'Content-Type':'application/xml','Cache-Control':'no-store'}});
}
