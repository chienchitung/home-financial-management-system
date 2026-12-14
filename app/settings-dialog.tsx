'use client';

import { useEffect, useRef, useState } from 'react';
import type { GeminiSettings } from '../lib/settings';

type State = { gemini: GeminiSettings };

/** Settings for reading photographed bills: the Gemini API key (write-only) and model. */
export function SettingsDialog({ open, close }: { open: boolean; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<State>();
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();

  useEffect(() => {
    if (!open) { dialog.current?.close(); return; }
    dialog.current?.showModal();
    setApiKey(''); setMessage(undefined);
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
      setState(result); setModel(result.gemini.model); setApiKey('');
      setMessage({ text: done ?? '已儲存。' });
    } catch (error) { setMessage({ text: error instanceof Error ? error.message : '儲存失敗，請稍後再試。', error: true }); }
    finally { setSaving(false); }
  }

  const gemini = state?.gemini;
  const status = !gemini ? '讀取中…'
    : gemini.source === 'settings' ? `已設定（尾碼 ••••${gemini.hint}）`
    : gemini.source === 'environment' ? `使用伺服器環境變數（尾碼 ••••${gemini.hint}）`
    : '尚未設定，拍照上傳後需手動填寫';
  const modelChanged = gemini && model.trim() !== gemini.model;

  return <dialog ref={dialog} className="settings-dialog" aria-labelledby="settings-title" onCancel={event => { if (saving) event.preventDefault(); else close(); }} onClose={() => { if (open) close(); }}>
    <div className="settings-head"><h2 id="settings-title">設定</h2>
      <button type="button" className="icon-button" aria-label="關閉設定" disabled={saving} onClick={close}>×</button></div>
    <section aria-labelledby="gemini-title">
      <h3 id="gemini-title">帳單照片辨識（Gemini）</h3>
      <p className="settings-help">上傳帳單照片時，用 Google Gemini 讀出名稱、金額和繳費期限，你核對後再確認。API key 可在 Google AI Studio 免費建立。</p>
      <p className={'settings-status' + (gemini?.source === 'none' ? '' : ' on')} role="status"><span className="dot" aria-hidden="true" />{status}</p>
      {gemini?.unreadable && <p className="settings-warning">先前儲存的 key 無法解密（伺服器密鑰已更換），請重新輸入。</p>}
      <form onSubmit={event => { event.preventDefault(); void call('PUT', { geminiApiKey: apiKey, ...(modelChanged ? { geminiModel: model } : {}) }, apiKey ? '已儲存並通過測試。' : '已更新模型。'); }}>
        <label>{gemini?.source === 'none' ? 'API key' : '換成新的 API key'}
          <input type="password" name="gemini-api-key" autoComplete="off" spellCheck={false} placeholder={gemini?.source === 'none' ? '貼上 API key' : '留空則保留目前的 key'} value={apiKey} onChange={event => setApiKey(event.target.value)} disabled={saving} /></label>
        <label>模型
          <input name="gemini-model" autoComplete="off" spellCheck={false} value={model} onChange={event => setModel(event.target.value)} disabled={saving} /></label>
        <div className="dialog-actions">
          {gemini?.source === 'settings' && <button type="button" className="danger-text" disabled={saving} onClick={() => call('DELETE', undefined, '已移除 API key。')}>移除 key</button>}
          <button className="primary" disabled={saving || (!apiKey.trim() && !modelChanged)}>{saving ? '測試中…' : '儲存並測試'}</button>
        </div>
      </form>
      {message && <p className={'settings-message' + (message.error ? ' error' : '')} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
      <p className="settings-note">key 加密後存在帳本資料庫，之後只顯示末四碼，隨時可以替換或移除。照片會傳給 Google 辨識；免費方案的資料可能被 Google 用於改進服務。</p>
    </section>
  </dialog>;
}
