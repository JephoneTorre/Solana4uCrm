import {createHash,randomBytes} from 'node:crypto';
import {readFile,rename,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {parseEnv} from 'node:util';
import {AssessmentDrive} from '../lib/field-drive.ts';

const envFile='.env.local';
const callback='/drive-oauth';
const tokenEndpoint='https://oauth2.googleapis.com/token';

async function authorize() {
  const [, , credentialsFile, expectedEmail]=process.argv;
  if (!credentialsFile || !expectedEmail) {
    throw new Error('Usage: node deploy/authorize-drive.mjs <Desktop OAuth JSON path> <Drive account email>');
  }
  const text=await readFile(envFile,'utf8');
  const settings=parseEnv(text);
  if (!settings.CRM_DRIVE_ROOT_ID) throw new Error('Configure CRM_DRIVE_ROOT_ID in .env.local first.');
  const {installed}=JSON.parse(await readFile(credentialsFile,'utf8'));
  if (!installed?.client_id || !installed?.client_secret) throw new Error('Use a Google Cloud Desktop app OAuth JSON file.');

  const state=randomBytes(32).toString('base64url');
  const verifier=randomBytes(32).toString('base64url');
  const result=Promise.withResolvers();
  const server=createServer((request,response)=>{
    const url=new URL(request.url,'http://127.0.0.1');
    if (request.method!=='GET' || url.pathname!==callback || url.searchParams.get('state')!==state) {
      response.writeHead(404).end();
      return;
    }
    const code=url.searchParams.get('code');
    response.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
    if (code) {
      response.end('Google returned your authorization. You can close this tab.');
      result.resolve(code);
    } else {
      response.end('Drive authorization was declined.');
      result.reject(new Error('Drive authorization was declined.'));
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const redirectUri=`http://127.0.0.1:${server.address().port}${callback}`;
  const consent=new URL('https://accounts.google.com/o/oauth2/v2/auth');
  consent.search=new URLSearchParams({client_id:installed.client_id,redirect_uri:redirectUri,response_type:'code',
    access_type:'offline',prompt:'consent',scope:'https://www.googleapis.com/auth/drive',state,login_hint:expectedEmail,
    code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}).toString();
  console.log('Open the authorization URL in Chrome and complete Google consent:');
  console.log(consent.toString());
  const timeout=setTimeout(()=>result.reject(new Error('Google authorization timed out.')),300000);
  let code;
  try {code=await result.promise;}
  finally {clearTimeout(timeout);server.close();}

  const token=await fetch(tokenEndpoint,{method:'POST',signal:AbortSignal.timeout(15000),body:new URLSearchParams({
    grant_type:'authorization_code',client_id:installed.client_id,client_secret:installed.client_secret,
    redirect_uri:redirectUri,code,code_verifier:verifier
  })});
  if (!token.ok) throw new Error(`Google could not exchange the authorization code (HTTP ${token.status}).`);
  const {refresh_token:refreshToken}=await token.json();
  if (typeof refreshToken!=='string' || !refreshToken) throw new Error('Google did not return an offline refresh token.');

  const drive=new AssessmentDrive({root:settings.CRM_DRIVE_ROOT_ID,sharedDrive:settings.CRM_DRIVE_SHARED_ID || undefined,
    expectedEmail,clientId:installed.client_id,clientSecret:installed.client_secret,refreshToken});
  await drive.preflight();
  const values={CRM_DRIVE_ACCOUNT:expectedEmail,CRM_DRIVE_OAUTH_CLIENT_ID:installed.client_id,
    CRM_DRIVE_OAUTH_CLIENT_SECRET:installed.client_secret,CRM_DRIVE_OAUTH_REFRESH_TOKEN:refreshToken,
    CRM_DRIVE_WORKER_TOKEN:settings.CRM_DRIVE_WORKER_TOKEN || randomBytes(32).toString('hex')};
  const current=await readFile(envFile,'utf8');
  const preserved=current.split(/\r?\n/).filter(line=>!Object.hasOwn(values,/^\s*(\w+)\s*=/.exec(line)?.[1])).join('\n').trimEnd();
  const credentials=Object.entries(values).map(([name,value])=>`${name}=${JSON.stringify(value)}`).join('\n');
  const pending=`${envFile}.${randomBytes(12).toString('hex')}.tmp`;
  try {
    await writeFile(pending,`${preserved}\n\n${credentials}\n`,{mode:0o600,flag:'wx'});
    await rename(pending,envFile);
  } finally {
    await rm(pending,{force:true});
  }
  console.log('Verified the Google account and destination, and saved Drive credentials in .env.local.');
}

authorize().catch(error=>{
  console.error(error instanceof Error ? error.message : 'Drive authorization failed.');
  process.exitCode=1;
});
