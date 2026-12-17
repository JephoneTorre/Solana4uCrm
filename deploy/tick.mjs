import {setTimeout as delay} from 'node:timers/promises';

const token = process.env.CRM_WORKER_TOKEN;
const driveToken=process.env.CRM_DRIVE_WORKER_TOKEN;
const driveOnly=process.argv.includes('--drive-only');
const calendarOnly=process.argv.includes('--calendar-only');
if (driveOnly && !driveToken) throw new Error('CRM_DRIVE_WORKER_TOKEN is required.');
if (!driveOnly && !token) throw new Error('CRM_WORKER_TOKEN is required.');
const base = new URL(process.env.CRM_WORKER_BASE_URL || 'http://127.0.0.1:3000');
async function poll(endpoint,authorization=token) {
  for (;;) {
    try {
      const result = await fetch(new URL('/api/internal/'+endpoint,base),{method:'POST',
        headers:{Authorization:'Bearer '+authorization},signal:AbortSignal.timeout(115000)});
      const body = await result.json().catch(()=>null);
      if (!result.ok) console.error(`[${endpoint}] HTTP ${result.status}`,body?.error ?? '');
      else if (body?.processed) console.info(`[${endpoint}] Processed ${body.processed} jobs.`);
    } catch (error) {
      console.error(`[${endpoint}] Request failed`,error.message);
    }
    await delay(15000);
  }
}
const jobs=driveOnly?[]:[poll('calendar-tick')];
if (!driveOnly && !calendarOnly) jobs.push(poll('tick'));
if (!calendarOnly && driveToken && (driveOnly || process.env.CRM_CLIENT_DRIVE_ENABLED==='true' || process.env.CRM_DRIVE_ENABLED==='true')) {
  jobs.push(poll('drive-tick',driveToken));
}
await Promise.all(jobs);
