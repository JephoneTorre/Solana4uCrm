import Workspace from './dashboard';
export const dynamic = 'force-dynamic';
export default function Page() {
  return <Workspace demo={process.env.CRM_MODE==='demo'}/>;
}
