import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import type {FullConfig} from '@playwright/test';

export default async function setup(config:FullConfig) {
  const origin=config.projects[0].use.baseURL!;
  const port=new URL(origin).port;
  const processLogs:string[]=[];
  const server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',port],{
    env:{...process.env,CRM_MODE:'demo',PUBLIC_ORIGIN:origin,CRM_DEMO_DIR:'.crm-demo/ui-'+Date.now(),NEXT_TELEMETRY_DISABLED:'1'},
    stdio:['ignore','pipe','pipe']
  });
  for(const stream of [server.stdout,server.stderr]) stream?.on('data',chunk=>processLogs.push(String(chunk)));
  server.on('error',error=>processLogs.push(error.message));
  async function stop() {
    if(server.pid && server.exitCode===null && server.signalCode===null) {
      const closed=once(server,'exit');
      server.kill();
      await closed;
    }
  }
  for(let attempt=0;attempt<90;attempt++) {
    if(server.exitCode!==null) break;
    try {
      const response=await fetch(origin+'/api/health',{signal:AbortSignal.timeout(750)});
      if(response.ok && (await response.json()).mode==='demo') return stop;
    } catch {}
    await delay(120);
  }
  await stop();
  throw new Error('The browser test server could not start. Run npm run build first.\n'+processLogs.join(''));
}
