import type { ReactNode } from 'react';

const artwork = {
  brand: <><path d="m3 10 9-7 9 7M5 9v11h14V9"/><path d="M9 13h6m-6 3h4"/></>,
  dashboard: <><rect x="3" y="3" width="7" height="8" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="15" width="7" height="6" rx="1.5"/></>,
  inbox: <><path d="M12 3v10m-4-4 4 4 4-4M6 8H4l-2 7v5h20v-5l-2-7h-2"/><path d="M2 15h6l2 2h4l2-2h6"/></>,
  report: <><path d="M5 3h10l4 4v14H5zM15 3v5h4M8 17v-3m4 3v-6m4 6v-4"/></>,
  income: <><path d="M5 5v14h14M9 10l4 4 6-7m-4 0h4v4"/></>,
  expense: <><path d="M5 5v14h14M9 8l4 4 6 2m-4 0h4v-4"/></>,
  balance: <><path d="M4 7h16M12 4v16m-5 0h10M7 7l-3 7h6zm10 0-3 7h6z"/></>,
  paper: <><path d="M5 3h14v18l-3-2-4 2-4-2-3 2zM8 8h8m-8 4h8m-8 4h4"/></>,
  card: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18M7 15h4"/></>,
  wallet: <><path d="M4 7h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a1 1 0 0 1-1-1V6a2 2 0 0 1 2-2h10v3"/><path d="M16 13.5h.01M20 11h-4a2.5 2.5 0 0 0 0 5h4"/></>,
  bank: <><path d="m3 9 9-6 9 6H3zm2 11h14M7 12v5m5-5v5m5-5v5"/></>,
  camera: <><path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="3"/></>,
  sync: <><path d="M20 9a8 8 0 0 0-14-3L3 9m0-5v5h5m-4 6a8 8 0 0 0 14 3l3-3m0 5v-5h-5"/></>,
  plus: <path d="M12 5v14M5 12h14"/>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/></>,
  check: <path d="m5 12 5 5L19 7"/>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></>,
  logout: <><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l-5-5 5-5M5 12h11"/></>,
  chevrons: <path d="m8 9 4-4 4 4m0 6-4 4-4-4"/>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8.5v.01"/></>,
  external: <path d="M14 4h6v6m0-6-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>,
  sparkle: <path d="M12 3c.6 4.2 2.8 6.4 7 7-4.2.6-6.4 2.8-7 7-.6-4.2-2.8-6.4-7-7 4.2-.6 6.4-2.8 7-7zm7 11c.3 1.7 1 2.6 2.5 3-1.5.4-2.2 1.3-2.5 3-.3-1.7-1-2.6-2.5-3 1.5-.4 2.2-1.3 2.5-3z"/>,
  reset: <><path d="M3 11a9 9 0 1 1 3 7M3 5v6h6"/></>,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof artwork;

export function Icon({ name }: { name: IconName }) {
  return <svg aria-hidden="true" className="icon" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
    {artwork[name]}
  </svg>;
}
