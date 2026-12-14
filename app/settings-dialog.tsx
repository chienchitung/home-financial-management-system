'use client';

import { useEffect, useRef, useState } from 'react';
import { DEFAULT_GEMINI_MODEL } from '../lib/gemini';
import type { GeminiSettings } from '../lib/settings';
import { Icon } from './icons';

type State = { gemini: GeminiSettings };

/** Settings for reading photographed bills: the Gemini API key (write-only) and model. */
export function SettingsDialog({ open, close }: { open: boolean; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<State>();
  const [apiKey, setApiKey] = useState('');
  const [reveal, setReveal] = useState(false);
  const [model, setModel] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();

  useEffect(() => {
    if (!open) { dialog.current?.close(); return; }
    dialog.current?.showModal();
    setApiKey(''); setReveal(false); setMessage(undefined);
    fetch('/api/settings').then(async response => {
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '讀取設定失敗。');
      setState(result); setModel(result.gemini.model);
    }).catch(error => setMessage({ text: error instanceof Error ? error.message : '讀取設定失敗。', error: true }));
  }, [open]);

  async function call(method: 'PUT' | 'DELETE', body?: object, done?: string) {
    setSaving(true); setMessage(undefined);
    try {
      const response = await fetch('/api/settings', { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
      if (response.status === 401) { window.location.href = '/login'; return; }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '儲存失敗，請稍後再試。');
      setState(result); setModel(result.gemini.model); setApiKey(''); setReveal(false);
      setMessage({ text: done ?? '已儲存。' });
    } catch (error) { setMessage({ text: error instanceof Error ? error.message : '儲存失敗，請稍後再試。', error: true }); }
    finally { setSaving(false); }
  }

  const gemini = state?.gemini;
  const enabled = gemini && gemini.source !== 'none';
  const modelChanged = gemini && model.trim() !== gemini.model;
  const canSave = !saving && (apiKey.trim() !== '' || !!modelChanged);

  return <dialog ref={dialog} className="sheet settings-dialog" aria-labelledby="settings-title" onCancel={event => { if (saving) event.preventDefault(); else close(); }} onClose={() => { if (open) close(); }}>
    <header className="sheet-head">
      <div><h2 id="settings-title">設定</h2><p>這些設定套用到整本帳本，家人登入看到的是同一份。</p></div>
      <button type="button" className="icon-button ghost" aria-label="關閉設定" disabled={saving} onClick={close}><Icon name="close" /></button>
    </header>

    <div className="sheet-body">
      <section className="setting-card" aria-labelledby="gemini-title">
        <div className="setting-card-head">
          <span className="icon-tile"><Icon name="sparkle" /></span>
          <div><h3 id="gemini-title">帳單照片辨識</h3><p>上傳帳單照片後，由 Google Gemini 讀出名稱、金額與繳費期限，你核對後再存入。</p></div>
          <span className={'pill ' + (enabled ? 'on' : 'off')}>{!gemini ? '讀取中' : enabled ? '已啟用' : '未啟用'}</span>
        </div>

        <p className={'key-status' + (enabled ? ' on' : '')} role="status">
          {!gemini ? '讀取中…'
            : gemini.source === 'settings' ? <>目前使用的 key <code>••••{gemini.hint}</code></>
            : gemini.source === 'environment' ? <>目前使用伺服器環境變數的 key <code>••••{gemini.hint}</code></>
            : '尚未設定 API key，上傳照片後需自己填寫。'}
        </p>
        {gemini?.unreadable && <p className="settings-warning" role="alert">先前儲存的 key 無法解密（伺服器密鑰已更換），請重新輸入。</p>}

        <form id="gemini-form" className="setting-fields" onSubmit={event => { event.preventDefault(); if (canSave) void call('PUT', { geminiApiKey: apiKey, ...(modelChanged ? { geminiModel: model } : {}) }, apiKey ? '已儲存，測試通過。' : '已更新模型。'); }}>
          <div className="field">
            <div className="field-label"><label htmlFor="gemini-api-key">API key</label>
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">取得 API key<Icon name="external" /></a></div>
            <div className="input-affix">
              <input id="gemini-api-key" type={reveal ? 'text' : 'password'} autoComplete="off" spellCheck={false}
                placeholder={enabled ? '貼上新的 key 以替換' : '貼上以 AIza 開頭的 key'} value={apiKey} onChange={event => setApiKey(event.target.value)} disabled={saving} />
              <button type="button" className="affix" aria-pressed={reveal} disabled={saving || !apiKey} onClick={() => setReveal(value => !value)}>{reveal ? '隱藏' : '顯示'}</button>
            </div>
            <small>{enabled ? '留空則保留目前的 key。' : '儲存前會先向 Google 確認 key 可以使用。'}</small>
          </div>
          <div className="field">
            <label htmlFor="gemini-model">模型</label>
            <input id="gemini-model" autoComplete="off" spellCheck={false} value={model} onChange={event => setModel(event.target.value)} disabled={saving} />
            <small>預設 {DEFAULT_GEMINI_MODEL}，一般不需更改。</small>
          </div>
        </form>

        {message && <p className={'inline-message' + (message.error ? ' error' : ' ok')} role={message.error ? 'alert' : 'status'}><Icon name={message.error ? 'info' : 'check'} />{message.text}</p>}

        <div className="callout"><Icon name="info" /><p>key 加密後存在帳本資料庫，之後只顯示末四碼，隨時可替換或移除。照片會傳給 Google 辨識；免費方案的內容可能被 Google 用於改進服務。</p></div>
      </section>
      <DriveSyncCard open={open} />
    </div>

    <footer className="sheet-foot">
      {gemini?.source === 'settings' && <button type="button" className="danger-text" disabled={saving} onClick={() => call('DELETE', undefined, '已移除 API key。')}>移除 key</button>}
      <span className="spacer" />
      <button type="button" disabled={saving} onClick={close}>完成</button>
      <button type="submit" form="gemini-form" className="primary" disabled={!canSave}>{saving ? '測試中…' : '儲存並測試'}</button>
    </footer>
  </dialog>;
}

type SyncState = { available: false } | { available: true; configured: boolean; created?: string; lastSeen?: string; key?: string };
const time = (iso?: string) => iso ? new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '';

/** Google Drive auto-import: a sync key for the Apps Script, shown once, and the steps to set the script up. */
function DriveSyncCard({ open }: { open: boolean }) {
  const [state, setState] = useState<SyncState>();
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    setError(''); setCopied('');
    fetch('/api/settings/sync').then(response => response.json()).then(setState).catch(() => setError('讀取同步設定失敗。'));
  }, [open]);

  async function change(method: 'POST' | 'DELETE') {
    if (method === 'POST' && state?.available && state.configured && !window.confirm('建立新金鑰後，舊的金鑰會失效，需要在 Apps Script 換成新的。要繼續嗎？')) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/settings/sync', { method });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '操作失敗。');
      setState(result);
    } catch (cause) { setError(cause instanceof Error ? cause.message : '操作失敗。'); }
    finally { setBusy(false); }
  }
  async function copy(label: string, text: string | (() => Promise<string>)) {
    try { await navigator.clipboard.writeText(typeof text === 'string' ? text : await text()); setCopied(label); setTimeout(() => setCopied(value => value === label ? '' : value), 2500); }
    catch { if (label === 'code') window.open('/drive-sync.js', '_blank'); else setError('無法複製，請手動選取。'); }
  }
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const ready = state?.available && state.configured;

  return <section className="setting-card" aria-labelledby="sync-title">
    <div className="setting-card-head">
      <span className="icon-tile"><Icon name="sync" /></span>
      <div><h3 id="sync-title">Google Drive 自動匯入</h3><p>每天由你 Drive 裡的 Apps Script 把新的對帳單 PDF 傳來，Gemini 讀出交易後，在「總覽」核對再匯入。</p></div>
      <span className={'pill ' + (ready && state.lastSeen ? 'on' : 'off')}>{!state ? '讀取中' : !state.available ? '無法使用' : !state.configured ? '未設定' : state.lastSeen ? '已連線' : '等待連線'}</span>
    </div>
    {state && !state.available && <p className="key-status">自動匯入需要雲端資料庫，本機模式無法使用。</p>}
    {state?.available && <>
      <p className={'key-status' + (ready ? ' on' : '')} role="status">
        {!state.configured ? '還沒有同步金鑰。' : state.lastSeen ? `上次同步 ${time(state.lastSeen)}` : `金鑰建立於 ${time(state.created)}，等待 Apps Script 第一次連線。`}
      </p>
      {state.key && <div className="secret-box">
        <div className="field-label"><b>同步金鑰（只顯示這一次）</b><button type="button" className="text-button" onClick={() => copy('key', state.key!)}>{copied === 'key' ? '已複製' : '複製'}</button></div>
        <code>{state.key}</code>
        <small>貼到 Apps Script 的指令碼屬性 LEDGER_KEY。關閉視窗後就看不到了；遺失時重新建立即可。</small>
      </div>}
      <ol className="steps-list">
        <li>{state.configured ? '已建立同步金鑰。' : '按下方「建立同步金鑰」。'}</li>
        <li>到 <a href="https://script.google.com/home/projects/create" target="_blank" rel="noreferrer">script.google.com</a> 建立新專案，刪掉預設內容，貼上程式碼。
          <button type="button" className="text-button" onClick={() => copy('code', () => fetch('/drive-sync.js').then(response => response.text()))}>{copied === 'code' ? '已複製' : '複製程式碼'}</button></li>
        <li>左側「專案設定 → 指令碼屬性」新增三項：
          <dl className="prop-list">
            <div><dt>LEDGER_URL</dt><dd><code>{origin}</code><button type="button" className="text-button" onClick={() => copy('url', origin)}>{copied === 'url' ? '已複製' : '複製'}</button></dd></div>
            <div><dt>LEDGER_KEY</dt><dd>上方的同步金鑰</dd></div>
            <div><dt>FOLDER_ID</dt><dd>對帳單<strong>最上層</strong>資料夾網址中 <code>folders/</code> 後面那串（底下的年份資料夾都會檢查，不用每年改）</dd></div>
          </dl></li>
        <li>上方選擇 <code>setup</code> 按「執行」並允許權限。之後每天早上自動檢查；想馬上更新就執行 <code>syncStatements</code>。</li>
      </ol>
      {error && <p className="inline-message error" role="alert"><Icon name="info" />{error}</p>}
      <div className="card-actions">
        {state.configured && <button type="button" className="danger-text" disabled={busy} onClick={() => change('DELETE')}>停用</button>}
        <span className="spacer" />
        <button type="button" className={state.configured ? '' : 'primary'} disabled={busy} onClick={() => change('POST')}>{state.configured ? '重新建立金鑰' : '建立同步金鑰'}</button>
      </div>
    </>}
  </section>;
}
