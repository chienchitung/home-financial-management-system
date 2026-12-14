'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from './icons';

/**
 * The account chip at the foot of the sidebar (top bar on phones). It opens a small menu with
 * settings and, when signed in with Google, sign-out.
 */
export function AccountMenu({ account, busy, openSettings, guard }: {
  /** undefined while the session is still loading: show a placeholder rather than the local-mode label. */
  account: { name: string; email: string } | null | undefined;
  busy: boolean;
  openSettings: () => void;
  guard: (action: () => void) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const logout = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); root.current?.querySelector<HTMLElement>('.account-chip')?.focus(); }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
        const index = items.indexOf(document.activeElement as HTMLElement);
        items[(index + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
        event.preventDefault();
      }
    };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key); };
  }, [open]);

  if (account === undefined) return <div className="account-area">
    <div className="account-chip loading" role="status" aria-label="讀取帳號中">
      <span className="avatar skeleton" aria-hidden="true"/>
      <span className="account-text" aria-hidden="true"><b className="skeleton-line"/><span className="skeleton-line short"/></span>
    </div>
  </div>;
  const name = account?.name || '本機帳本';
  const detail = account?.email || '資料存在這台電腦';
  return <div className="account-area" ref={root}>
    {open && <div className="account-menu" role="menu" aria-label="帳號">
      <div className="account-menu-head" aria-hidden="true"><b>{name}</b><span>{detail}</span></div>
      <button type="button" role="menuitem" onClick={() => { setOpen(false); openSettings(); }}><Icon name="settings" />設定</button>
      {account && <form ref={logout} method="post" action="/api/auth/logout">
        <button type="button" role="menuitem" onClick={() => { setOpen(false); guard(() => logout.current?.submit()); }}><Icon name="logout" />登出</button>
      </form>}
    </div>}
    <button type="button" className="account-chip" aria-label={`帳號：${name}`} aria-haspopup="menu" aria-expanded={open} disabled={busy} onClick={() => setOpen(value => !value)}>
      <span className={'avatar' + (account ? '' : ' local')} aria-hidden="true">{account ? name.slice(0, 1) : <Icon name="brand" />}</span>
      <span className="account-text"><b>{name}</b><span>{detail}</span></span>
      <Icon name="chevrons" />
    </button>
  </div>;
}
