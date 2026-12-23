'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ImportEdit, ImportItem } from '../lib/imports';
import type { Statement } from '../lib/statements';
import { money } from '../lib/summary';
import { Icon } from './icons';

const TYPE_LABEL: Record<string, string> = { account: '存款對帳單', credit_card: '信用卡帳單', debit_card: '簽帳金融卡', securities: '證券', other: '其他' };
const amount = (value: number) => (value < 0 ? '−' : '') + money(Math.abs(Math.round(value)));

/** Statements sent from Google Drive, waiting for the user to import or skip them. Hidden when there are none. */
export function ImportsPanel({ onImported }: { onImported: () => void }) {
  const [items, setItems] = useState<ImportItem[]>([]);
  const [working, setWorking] = useState('');
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();

  const load = useCallback(() => fetch('/api/imports').then(response => response.ok ? response.json() : { items: [] })
    .then(result => setItems(result.items ?? [])).catch(() => {}), []);
  useEffect(() => { void load(); }, [load]);
  // Readings take up to a minute; check again while any file is still being read.
  const reading = items.some(item => item.status === 'received');
  useEffect(() => { if (!reading) return; const timer = setInterval(load, 5000); return () => clearInterval(timer); }, [reading, load]);

  async function act(item: ImportItem, action: 'import' | 'skip' | 'retry') {
    setWorking(item.id + action); setMessage(undefined);
    try {
      const response = await fetch(`/api/imports/${item.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action }) });
      if (response.status === 401) { window.location.href = '/login'; return; }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '處理失敗，請稍後再試。');
      setItems(result.items ?? []);
      if (action === 'import') { setMessage({ text: `已匯入 ${item.name}。` }); onImported(); }
      if (action === 'skip') setMessage({ text: `已略過 ${item.name}。` });
    } catch (error) { setMessage({ text: error instanceof Error ? error.message : '處理失敗', error: true }); }
    finally { setWorking(''); }
  }

  async function edit(item: ImportItem, changes: ImportEdit) {
    setWorking(item.id + 'edit'); setMessage(undefined);
    try {
      const response = await fetch(`/api/imports/${item.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'edit', changes }) });
      if (response.status === 401) { window.location.href = '/login'; return; }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '修改失敗，請稍後再試。');
      setItems(result.items ?? []);
      setMessage({ text: '已更新，匯入時會用修改後的內容。' });
    } catch (error) { setMessage({ text: error instanceof Error ? error.message : '修改失敗', error: true }); }
    finally { setWorking(''); }
  }

  if (!items.length && !message) return null;
  const ready = items.filter(item => item.status === 'parsed').length;
  return <section className="panel imports-panel" aria-labelledby="imports-title">
    <div className="section-title wrap"><div><h2 id="imports-title">新的對帳單 <span className="count">{items.length}</span></h2>
      <small>從 Google Drive 自動收到，Gemini 讀出後請核對，讀錯的欄位可以直接改；按「匯入」才會計入收支{ready ? `，${ready} 份可匯入` : ''}。</small></div></div>
    {message && <p className={'inline-message ' + (message.error ? 'error' : 'ok')} role={message.error ? 'alert' : 'status'}><Icon name={message.error ? 'info' : 'check'} />{message.text}</p>}
    <div className="import-list">{items.map(item => <ImportCard key={item.id} item={item} working={working} act={act} edit={edit} />)}</div>
  </section>;
}

function ImportCard({ item, working, act, edit }: { item: ImportItem; working: string; act: (item: ImportItem, action: 'import' | 'skip' | 'retry') => void; edit: (item: ImportItem, changes: ImportEdit) => void }) {
  const statement = item.statement;
  const failedChecks = (item.checks ?? []).filter(check => !check.ok);
  const busy = working.startsWith(item.id);
  const stuck = item.status === 'received' && Date.now() - new Date(item.createdAt.replace(' ', 'T') + ':00+08:00').getTime() > 120_000;
  const title = statement ? `${statement.bank} ${Number(statement.statementMonth.slice(5))} 月${TYPE_LABEL[statement.statementType] ?? ''}` : item.name;
  return <article className={'import-card status-' + item.status}>
    <div className="import-head">
      <span className={'icon-tile' + (item.status === 'failed' ? ' warn' : '')}><Icon name={statement?.statementType === 'credit_card' || statement?.statementType === 'debit_card' ? 'card' : statement ? 'bank' : 'paper'} /></span>
      <div className="import-title"><b>{title}</b><small>{item.name} · 收到 {item.createdAt}</small></div>
      <span className={'badge ' + (item.status === 'parsed' ? (failedChecks.length ? 'pending' : 'done') : item.status === 'failed' ? 'overdue' : 'muted')}>
        {item.status === 'received' ? (stuck ? '辨識中斷' : '辨識中…') : item.status === 'failed' ? '無法匯入' : failedChecks.length ? '請核對' : '核對無誤'}</span>
    </div>
    {item.error && <p className="import-error">{item.error}</p>}
    {statement && <StatementSummary statement={statement} editable={item.status === 'parsed' && !busy} onEdit={changes => edit(item, changes)} />}
    {!!item.checks?.length && <ul className="check-list">{item.checks.map(check => <li key={check.label} className={check.ok ? 'ok' : 'bad'}>
      <Icon name={check.ok ? 'check' : 'info'} /><span><b>{check.label}</b>{check.detail}</span></li>)}</ul>}
    {statement && statement.rows.length > 0 && <details className="import-rows"><summary>查看 {statement.rows.length} 筆明細</summary>
      <div className="table-scroll"><table className="data-table"><thead><tr><th>日期</th><th>摘要</th><th>帳號</th><th>金額</th></tr></thead>
        <tbody>{statement.rows.map((row, index) => <tr key={index} className={row.cardPayment ? 'muted-row' : ''}>
          <td>{row.txnDate.slice(5)}</td><td className="text">{row.description}{row.memo ? <small> {row.memo}</small> : null}{row.cardPayment ? <small> （繳卡費）</small> : null}</td>
          <td>{row.account || '—'}</td><td className={row.amount < 0 ? 'out' : 'in'}>{row.currency !== 'TWD' ? row.currency + ' ' : ''}{amount(row.amount)}</td></tr>)}</tbody></table></div>
    </details>}
    <div className="import-actions">
      <a className="text-button" href={`/api/imports/${item.id}/file`} target="_blank" rel="noreferrer">開啟 PDF</a>
      <span className="spacer" />
      {item.retryable && (item.status === 'failed' || stuck || failedChecks.length > 0) && <button type="button" disabled={busy} onClick={() => act(item, 'retry')}>{working === item.id + 'retry' ? '辨識中…' : '重新辨識'}</button>}
      <button type="button" disabled={busy} onClick={() => act(item, 'skip')}>略過</button>
      {item.status === 'parsed' && <button type="button" className="primary" disabled={busy} onClick={() => act(item, 'import')}>{working === item.id + 'import' ? '匯入中…' : failedChecks.length ? '仍要匯入' : '匯入'}</button>}
    </div>
  </article>;
}

/** The headline figures. While the statement waits for import, the ones a bill depends on can be corrected in place. */
function StatementSummary({ statement, editable, onEdit }: { statement: Statement; editable: boolean; onEdit: (changes: ImportEdit) => void }) {
  const out = statement.rows.filter(row => row.amount < 0 && !row.cardPayment && row.currency === 'TWD').reduce((sum, row) => sum + row.amount, 0);
  const inn = statement.rows.filter(row => row.amount > 0 && !row.cardPayment && row.currency === 'TWD').reduce((sum, row) => sum + row.amount, 0);
  const card = statement.statementType === 'credit_card';
  const month = <input type="month" aria-label="帳單月份" key={statement.statementMonth} defaultValue={statement.statementMonth} disabled={!editable} required
    onChange={event => { const value = event.target.value; if (value && value !== statement.statementMonth) onEdit({ statementMonth: value }); }}/>;
  const due = <input type="number" aria-label="本期應繳" inputMode="numeric" min="0" step="1" key={statement.amountDue ?? 'none'} defaultValue={statement.amountDue ?? ''}
    placeholder="未讀到" disabled={!editable} required
    onBlur={event => { const value = event.target.value.trim(); const number = Number(value);
      if (value && Number.isInteger(number) && number !== statement.amountDue) onEdit({ amountDue: number }); }}/>;
  const date = <input type="date" aria-label="繳款期限" key={statement.dueDate ?? 'none'} defaultValue={statement.dueDate ?? ''} disabled={!editable} required
    onChange={event => { const value = event.target.value; if (value && value !== statement.dueDate) onEdit({ dueDate: value }); }}/>;
  const facts: [string, React.ReactNode][] = card
    ? [['帳單月份', month], ['本期應繳', due], ['繳款期限', date], ['消費', amount(out)], ['交易', `${statement.rows.length} 筆`]]
    : [['對帳單月份', month], ['支出', amount(out)], ['存入', amount(inn)], ['交易', `${statement.rows.length} 筆`], ['帳戶', `${statement.accounts.length || '—'} 個`]];
  return <dl className="import-facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>;
}
