import {createHash,randomUUID} from 'node:crypto';
import {appendFile,link,lstat,mkdir,open,readFile,readdir,realpath,unlink} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const windowsUnsafe = /[<>:"/\\|?*\u0000-\u001f]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const normalize = value => process.platform==='win32'?value.toLowerCase():value;
const validName = value => typeof value==='string' && value.length>0 && value.length<=100 && !windowsUnsafe.test(value);
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function checkDirectory(directory) {
  const stats = await lstat(directory);
  if (!stats.isDirectory() || stats.isSymbolicLink() || normalize(await realpath(directory))!==normalize(directory)) {
    throw new Error('Archive path must be a local directory without junctions or symlinks.');
  }
}
async function canonicalRoot(root) {
  const absolute = path.resolve(root);
  const stats = await lstat(absolute);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new Error('Archive root must be a local directory.');
  return realpath(absolute);
}
async function findFolder(root,job) {
  if (path.basename(root)!=='04 ASB_LEADS') throw new Error('Archive root must be named 04 ASB_LEADS.');
  await checkDirectory(root);
  const entries = await readdir(root,{withFileTypes:true});
  if (job.folder && !validName(job.folder)) throw new Error('The approved client folder name is unsafe.');
  const isb = String(job.isb).toLowerCase();
  const approved = job.folder?.toLowerCase();
  const named = entries.filter(entry=>entry.name.toLowerCase()===approved);
  const existing = entries.filter(entry=>{
    const name = entry.name.toLowerCase();
    return name===isb || name.startsWith(isb+' ');
  });
  if (!named.length && existing.length>1) throw new Error('Multiple folders match this ISB ID. Set the exact folder on the client card.');
  const name = named[0]?.name ?? existing[0]?.name ?? job.folder;
  if (!validName(name)) throw new Error('Set an approved archive folder name on the client card.');
  const destination = path.join(root,name);
  try {await mkdir(destination);} catch (error) {if (error.code!=='EEXIST') throw error;}
  await checkDirectory(destination);
  return destination;
}
function filename(name,id) {
  if (!uuid.test(id)) throw new Error('Invalid archive job ID.');
  const safe = String(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').replace(/^[. ]+|[. ]+$/g,'') || 'document';
  const extension = path.extname(safe).slice(0,14).replace(/[. ]$/,'');
  let stem = path.basename(safe,path.extname(safe)).slice(0,95).trim() || 'document';
  if (windowsUnsafe.test(stem)) stem = '_'+stem.replace(/[. ]+$/,'');
  return stem+' ['+id.toLowerCase()+']'+extension;
}
export async function saveArchive(root,job,bytes) {
  if (bytes.length!==job.file.size_bytes) throw new Error('The downloaded file size changed.');
  const canonical = await canonicalRoot(root);
  const folder = await findFolder(canonical,job);
  const destination = path.join(folder,filename(job.file.name,job.id));
  const scratch = path.join(folder,'.solana4u-'+randomUUID()+'.part');
  let scratchCreated = false;
  try {
    const handle = await open(scratch,'wx');
    scratchCreated = true;
    try {await handle.writeFile(bytes);await handle.sync();} finally {await handle.close();}
    await checkDirectory(folder);
    try {await link(scratch,destination);}
    catch (error) {
      if (error.code!=='EEXIST') throw error;
      const existing = await lstat(destination);
      if (!existing.isFile() || existing.isSymbolicLink() || existing.size!==bytes.length ||
          normalize(await realpath(destination))!==normalize(destination) || hash(await readFile(destination))!==hash(bytes)) {
        throw new Error('An archive path already exists with different contents. It was preserved.');
      }
    }
    return path.relative(canonical,destination);
  } finally {if (scratchCreated) await unlink(scratch).catch(()=>{});}
}
export function createArchiveClient({origin,token,allowLoopback=false}) {
  const url = new URL(origin);
  const isLocal = ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  if (url.username||url.password||url.pathname!=='/'||url.search||url.hash ||
      !(url.protocol==='https:' || (allowLoopback && isLocal && url.protocol==='http:'))) {
    throw new Error('Use the CRM HTTPS origin. Loopback HTTP is available for demo only.');
  }
  if (!token) throw new Error('Set the machine archive token.');
  async function request(route,options={}) {
    const result = await fetch(new URL('/api/archive/'+route,url),{
      method:options.method??'POST',redirect:'error',signal:AbortSignal.timeout(45000),
      headers:{Authorization:'Bearer '+token,...(options.lease?{'X-Archive-Lease':options.lease}:{}),
        ...(options.body?{'Content-Type':'application/json'}:{})},
      body:options.body?JSON.stringify(options.body):undefined
    });
    if (!result.ok) throw new Error('CRM archive '+route.split('/')[0]+' returned HTTP '+result.status+'.');
    return result;
  }
  return {
    claim:async()=> (await request('claim')).json(),
    file:async job=> Buffer.from(await (await request('file/'+job.id,{method:'GET',lease:job.lease_token})).arrayBuffer()),
    finish:async(job,body)=>request('finish/'+job.id,{lease:job.lease_token,body})
  };
}
export async function runOnce(client,root,log=()=>{}) {
  const job = await client.claim();
  if (!job) return false;
  let archived;
  try {archived = await saveArchive(root,job,await client.file(job));}
  catch (error) {
    log('Job '+job.id+' failed ('+(error.code || 'archive filesystem or validation error')+').');
    await client.finish(job,{error:String(error.code || error.message).slice(0,500)});
    return true;
  }
  await client.finish(job,{path:archived});
  log('Job '+job.id+' saved to local Sync folder.');
  return true;
}
async function main() {
  const configFile = process.argv[2];
  if (!configFile) throw new Error('Usage: node archive/helper.mjs path/to/archive.local.json [--once]');
  const config = JSON.parse((await readFile(configFile,'utf8')).replace(/^\uFEFF/,''));
  const root = path.resolve(config.root);
  const logging = path.resolve(config.logFile);
  await mkdir(path.dirname(logging),{recursive:true});
  const log = message=>{
    const line = new Date().toISOString()+' '+message;
    console.log(line);
    void appendFile(logging,line+'\n').catch(()=>console.error('Could not append to archive log.'));
  };
  const client = createArchiveClient({...config,token:process.env.CRM_ARCHIVE_TOKEN || config.token});
  log('CRM archive helper started.');
  do {
    try {
      if (await runOnce(client,root,log) && !process.argv.includes('--once')) continue;
    } catch (error) {
      log((error.code || error.message)+ ' The helper will resume polling when the CRM is reachable.');
      if (process.argv.includes('--once')) process.exitCode=1;
    }
    if (process.argv.includes('--once')) break;
    await delay(Math.max(5,Number(config.pollSeconds)||30)*1000);
  } while (true);
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
}
