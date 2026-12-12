import {setTimeout as delay} from 'node:timers/promises';

const token = process.env.CRM_WORKER_TOKEN;
if (!token) throw new Error('CRM_WORKER_TOKEN is required.');
const base = new URL(process.env.CRM_WORKER_BASE_URL || 'http://127.0.0.1:3000');
async function poll(endpoint) {
  for (;;) {
    try {
      const result = await fetch(new URL('/api/internal/'+endpoint,base),{method:'POST',
        headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(115000)});
      const body = await result.json().catch(()=>null);
      if (!result.ok) console.error(`[${endpoint}] HTTP ${result.status}`,body?.error ?? '');
      else if (body?.processed) console.info(`[${endpoint}] Processed ${body.processed} jobs.`);
    } catch (error) {
      console.error(`[${endpoint}] Request failed`,error.message);
    }
    await delay(15000);
  }
}
await Promise.all([poll('tick'),poll('calendar-tick')]);
