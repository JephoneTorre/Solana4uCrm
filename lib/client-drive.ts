import {AssessmentDrive,DriveError,Review,driveFolderMime} from './field-drive';

export type ClientDriveJob={
  id:string; client_id:string; lease_token:string; isb:string;
  drive_id:string|null; folder_id:string|null; file_id:string|null;
  file:{name:string;size:number;key:string}|null;
};

export type ClientDriveQueue={
  claim():Promise<ClientDriveJob|null>;
  reserve(job:ClientDriveJob,id:string):Promise<boolean>;
  finish(job:ClientDriveJob,state:'Pending'|'Review'|'Archived',detail:string|null,folder:string|null):Promise<boolean>;
  download(key:string):Promise<Blob>;
};

export async function archiveClientDrive(queue:ClientDriveQueue,drive:AssessmentDrive) {
  const job=await queue.claim();
  if (!job) return 0;
  const reserveItem=async ()=>{
    if (job.drive_id) return job.drive_id;
    const id=await drive.allocate();
    if (!await queue.reserve(job,id)) throw new Error('The client Drive lease expired.');
    return id;
  };

  try {
    await drive.preflight();
    let folder=job.folder_id;
    if (folder) await drive.validateFolder(await drive.get(folder),drive.root,'mapped ISB client');
    if (job.file_id) {
      if (!folder || !job.file) throw new Review('The file no longer belongs to an available client archive.');
      const blob=await queue.download(job.file.key);
      if (blob.size!==job.file.size) throw new Review('The stored file size differs from the CRM attachment.');
      const mime=/^[\w.+-]+\/[\w.+-]+$/.test(blob.type) && !blob.type.startsWith('application/vnd.google-apps.')
        ? blob.type : 'application/octet-stream';
      await drive.ensure(await reserveItem(),folder,job.file.name,mime,job.file_id,
        new Uint8Array(await blob.arrayBuffer()),'solana4uClientFile');
    } else if (!folder) {
      const reserved=job.drive_id && await drive.get(job.drive_id);
      const existing=reserved ? null : await drive.collection(drive.root,job.isb);
      const item=existing ?? await drive.ensure(await reserveItem(),drive.root,job.isb,driveFolderMime,job.client_id,undefined,'solana4uClientFolder');
      await drive.validateFolder(item,drive.root,'ISB client');
      if (item.name!==job.isb) throw new Review('The Drive folder name differs from the client ISB. Verify its title before retrying.');
      folder=item.id;
    }
    if (!await queue.finish(job,'Archived',null,folder)) throw new Error('The client Drive lease expired.');
  } catch(error) {
    const detail=error instanceof Review || error instanceof DriveError ? error.message : 'The Drive job was interrupted. The worker will retry.';
    await queue.finish(job,error instanceof Review?'Review':'Pending',detail,null);
  }
  return 1;
}
