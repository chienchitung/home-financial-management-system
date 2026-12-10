import type { Metadata, Viewport } from 'next';
import './style.css';

export const metadata: Metadata = { title: '家用帳本', description: '家庭收支、帳單與投資管理' };
export const viewport: Viewport = { themeColor: '#f6f7f4', width: 'device-width', initialScale: 1 };
export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="zh-Hant"><body>{children}</body></html>;
}
