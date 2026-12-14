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
    </div>

    <footer className="sheet-foot">
      {gemini?.source === 'settings' && <button type="button" className="danger-text" disabled={saving} onClick={() => call('DELETE', undefined, '已移除 API key。')}>移除 key</button>}
      <span className="spacer" />
      <button type="button" disabled={saving} onClick={close}>完成</button>
      <button type="submit" form="gemini-form" className="primary" disabled={!canSave}>{saving ? '測試中…' : '儲存並測試'}</button>
    </footer>
  </dialog>;
}
