'use client';

import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode, type FormHTMLAttributes } from 'react';

type Entry = { form: HTMLFormElement; save: () => Promise<boolean> };
type Guard = (next: () => void, scope?: HTMLFormElement | null) => void;
const Safety = createContext<{ guard: Guard; dirty: Map<HTMLFormElement, Entry> } | null>(null);
export function useFormSafety() {
  const value = useContext(Safety);
  if (!value) throw new Error('FormSafety is required');
  return value;
}

export function FormSafety({ children }: { children: ReactNode }) {
  const dirty = useRef(new Map<HTMLFormElement, Entry>()).current;
  const [pending, setPending] = useState<{ next: () => void; entries: Entry[] }>();
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const leaving = useRef(false);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if ([...dirty.keys()].some(form => form.isConnected)) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  useEffect(() => { if (pending) dialog.current?.showModal(); else dialog.current?.close(); }, [pending]);
  const guard: Guard = (next, scope) => {
    if (leaving.current) return;
    const entries = [...dirty.values()].filter(entry => entry.form.isConnected && (!scope || entry.form === scope));
    if (entries.length) setPending({ next, entries }); else next();
  };
  return <Safety.Provider value={{ guard, dirty }}>{children}
    <dialog ref={dialog} className="unsaved-dialog" aria-labelledby="unsaved-title" aria-describedby="unsaved-description" onCancel={event => { event.preventDefault(); if (!saving) setPending(undefined); }}>
      <h2 id="unsaved-title">還有尚未儲存的修改</h2>
      <p id="unsaved-description">可先儲存再離開，或繼續填寫。放棄修改只會取消這次輸入。</p>
      <div className="dialog-actions">
        <button autoFocus disabled={saving} onClick={() => setPending(undefined)}>繼續編輯</button>
        <button disabled={saving} onClick={() => {
          const next = pending?.next;
          pending?.entries.forEach(({ form }) => { form.reset(); dirty.delete(form); });
          setPending(undefined); next?.();
        }}>放棄修改</button>
        <button className="primary" disabled={saving} onClick={async () => {
          if (!pending) return;
          setSaving(true); leaving.current = true;
          // Close the modal so native validation and the affected form can receive focus.
          dialog.current?.close();
          try {
            for (const entry of pending.entries) {
              if (entry.form.isConnected && !await entry.save()) { setPending(undefined); return; }
            }
            const next = pending.next; setPending(undefined); leaving.current = false; next();
          } finally { leaving.current = false; setSaving(false); }
        }}>{saving ? '儲存中…' : '儲存並離開'}</button>
      </div>
    </dialog>
  </Safety.Provider>;
}

type Props = Omit<FormHTMLAttributes<HTMLFormElement>, 'onSubmit'> & {
  onSave: (data: FormData) => Promise<boolean>;
  onSaved?: () => void;
};

const fieldNames: Record<string, string> = {
  title: '帳單名稱', amount: '應繳金額', due: '繳費期限', salary: '薪資金額',
  receivedOn: '實際入帳日', startMonth: '起始月份', endMonth: '最後一期',
  dueDay: '每期繳費日', date: '繳款日', interval: '週期', source: '類型',
};
function fieldLabel(element: HTMLInputElement | HTMLSelectElement): string {
  const label = element.closest('label');
  const text = label ? [...label.childNodes].filter(node => node.nodeType === 3).map(node => node.textContent?.trim()).filter(Boolean).join('') : '';
  return text || fieldNames[element.name] || element.name || '這個欄位';
}
function fieldError(element: HTMLInputElement | HTMLSelectElement): string {
  const name = fieldLabel(element);
  const validity = element.validity;
  if (validity.valueMissing) return element.type === 'number' ? `請填寫${name}（只能填非負整數，不用加逗號）。` : `請填寫${name}。`;
  if (validity.badInput || validity.typeMismatch) return `${name}格式不正確，請只填數字，不用加逗號或 NT$。`;
  if (validity.rangeUnderflow) return element instanceof HTMLInputElement ? `${name}不能小於 ${element.min}。` : `${name}小於允許的最小值。`;
  if (validity.rangeOverflow) return element instanceof HTMLInputElement ? `${name}不能晚於 ${element.max}。` : `${name}超出允許的範圍。`;
  if (validity.stepMismatch) return `${name}只能填整數。`;
  return `請檢查${name}的填寫內容。`;
}
export function TrackedForm({ onSave, onSaved, children, onChangeCapture, onReset, ...props }: Props) {
  const form = useRef<HTMLFormElement>(null);
  const inFlight = useRef(false);
  const revision = useRef(0);
  const { dirty } = useFormSafety();
  const [feedback, setFeedback] = useState('');
  const feedbackId = useId();
  const latest = useRef({ onSave, onSaved }); latest.current = { onSave, onSaved };
  useEffect(() => { const element = form.current; return () => { if (element) dirty.delete(element); }; }, [dirty]);
  function showFieldError(element: HTMLInputElement | HTMLSelectElement) {
    element.setAttribute('aria-invalid', 'true');
    element.setAttribute('aria-describedby', feedbackId);
    setFeedback(fieldError(element));
  }
  async function save() {
    const element = form.current;
    if (!element || inFlight.current) return false;
    if (!element.reportValidity()) {
      const invalid = element.querySelector<HTMLInputElement | HTMLSelectElement>(':invalid');
      invalid?.focus();
      if (invalid) showFieldError(invalid);
      return false;
    }
    inFlight.current = true;
    const submittedRevision = revision.current;
    try {
      const ok = await latest.current.onSave(new FormData(element));
      if (ok && revision.current !== submittedRevision) { setFeedback('剛才送出的內容已儲存，你之後改的還沒存，請再按一次儲存。'); return false; }
      if (ok) { dirty.delete(element); setFeedback('已儲存'); latest.current.onSaved?.(); }
      else { setFeedback('尚未儲存，請查看錯誤提示後重試。'); element.scrollIntoView({ block: 'center' }); }
      return ok;
    } finally { inFlight.current = false; }
  }
  return <form {...props} ref={form} onInvalidCapture={() => {
    // Native constraint validation blocks the submit event on invalid input,
    // so save() never runs for ordinary save attempts. Catch the invalid event
    // here so the Chinese field error and ARIA attributes are still applied,
    // while native validation (bubble + focus) is left untouched.
    const invalid = form.current?.querySelector<HTMLInputElement | HTMLSelectElement>(':invalid');
    if (invalid) showFieldError(invalid);
  }} onChangeCapture={event => {
    revision.current += 1;
    (event.target as HTMLElement).removeAttribute?.('aria-invalid');
    if (form.current) dirty.set(form.current, { form: form.current, save });
    setFeedback('尚未儲存'); onChangeCapture?.(event);
  }} onReset={event => { if (form.current) dirty.delete(form.current); setFeedback(''); onReset?.(event); }} onSubmit={event => { event.preventDefault(); void save(); }}>
    {children}<p id={feedbackId} className="form-feedback" role="status">{feedback}</p>
  </form>;
}
