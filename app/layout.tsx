import type {Metadata} from 'next';
import './frontend.css';

export const metadata:Metadata = {title:'Solana4U CRM',description:'Solar sales and field operations across Panay and Guimaras'};
export default function Layout({children}:Readonly<{children:React.ReactNode}>) {
  return <html lang="en"><body>{children}</body></html>;
}
