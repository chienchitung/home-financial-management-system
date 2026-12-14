'use client';

import { useEffect, useState } from 'react';
import { type Bill, type Draft, type Ledger } from '../lib/model';
import { checklist, money, needsPayment, shiftMonth, summarize, taipeiToday } from '../lib/summary';
import { Icon } from './icons';
import { MonthlyTrend } from './report-charts';
import { AssetsOverview } from './assets-overview';
import { CashflowOverview } from './cashflow-overview';
import { FormSafety, TrackedForm, useFormSafety } from './form-safety';
import { formatSize, prepareImage, UPLOAD_LIMIT_BYTES } from './image-resize';
import { SettingsDialog } from './settings-dialog';
import { AccountMenu } from './account-menu';
import { ImportsPanel } from './imports-panel';
import { BillEditor, BillList, DraftRow, MonthBills, ScheduleSettings } from './bill-manager';

const sections = [
  { title: '總覽', icon: 'dashboard', heading: '收支概況', subtitle: '依銀行與信用卡對帳單計算的長期平均' },
  { title: '帳單', icon: 'inbox', heading: '帳單', subtitle: '收齊、核對、繳款，一個月一次' },
  { title: '資產', icon: 'wallet', heading: '資產', subtitle: '各銀行與證券帳戶的月底餘額' },
  { title: '收入與投資', icon: 'report', heading: '收入與投資', subtitle: '每月薪資、投資投入與股息' },
] as const;
const monthLabel = (value: string) => `${Number(value.slice(5))} 月`;
const optionalAmount = (value: FormDataEntryValue | null) => value === null || String(value).trim() === '' ? null : Number(value);

export default function Home() { return <FormSafety><LedgerApp/></FormSafety>; }

function LedgerApp() {
  const { guard } = useFormSafety();
  const [destination,setDestination]=useState<{id:string}>();
  const [data,setData]=useState<Ledger>();
  const [tab,setTab]=useState<(typeof sections)[number]['title']>('總覽');
  const [month,setMonth]=useState('');
  const [today,setToday]=useState('');
  const [review,setReview]=useState<{record:Draft;editing:boolean}>();
  const [uploading,setUploading]=useState(false);
  const [reading,setReading]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState(false);
  const [settingsOpen,setSettingsOpen]=useState(false);
  const [preferencesOpen,setPreferencesOpen]=useState(false);
  const [refreshKey,setRefreshKey]=useState(0);
  const [account,setAccount]=useState<{name:string;email:string}|null>(null);
  useEffect(()=>{
    const today=taipeiToday();setToday(today);setMonth(today.slice(0,7));
    fetch('/api/auth/session').then(response=>response.json()).then(result=>{setAccount(result.user??null);}).catch(()=>{});
    fetch('/api/ledger').then(async response=>{if(response.status===401){window.location.href='/login';return;}const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error);setData(result);})
      .catch(cause=>{setError(true);setMessage((cause instanceof Error&&cause.message)||'無法載入帳本，請重新整理。');});
  },[]);
  /** After statements are imported: reload the ledger (new card bills) and the statement-based views. */
  function refreshAfterImport(){
    fetch('/api/ledger').then(response=>response.ok?response.json():undefined).then(result=>{if(result)setData(result);}).catch(()=>{});
    setRefreshKey(key=>key+1);
  }
  useEffect(()=>{
    if(!message||error)return;
    const timer=setTimeout(()=>setMessage(''),6000);
    return ()=>clearTimeout(timer);
  },[message,error]);
  async function send(action:string,fields:Record<string,unknown>,done:string):Promise<Ledger|undefined> {
    setBusy(true);setMessage('');
    try {
      const response=await fetch('/api/ledger',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...fields})});
      if(response.status===401){window.location.href='/login';return undefined;}
      const result=await response.json();if(!response.ok)throw new Error(result.error);
      setData(result);setError(false);setMessage(done);return result;
    } catch(cause){setError(true);setMessage(cause instanceof Error?cause.message:'操作失敗');return undefined;}
    finally{setBusy(false);}
  }
  useEffect(()=>{
    if (!destination) return;
    const frame=requestAnimationFrame(()=>{
      const target=document.getElementById(destination.id);
      if (target instanceof HTMLDetailsElement) target.open=true;
      target?.scrollIntoView({block:target instanceof HTMLInputElement?'center':'start'});
      const focus=target instanceof HTMLInputElement ? target : target?.querySelector<HTMLElement>('input:not([type="hidden"])') ?? target?.querySelector<HTMLElement>('button, summary, h2, h3');
      focus?.focus({preventScroll:true});
    });
    return ()=>cancelAnimationFrame(frame);
  },[destination]);
  function navigate(next:typeof tab, id?:string){
    if(busy)return;
    guard(()=>{setTab(next);setReview(undefined);setMessage('');
      if(id==='fixed-settings')setSettingsOpen(true);
      if(id)setDestination({id});else window.scrollTo(0,0);
    });
  }
  function changeMonth(next:string){if(next&&next!==month&&!busy)guard(()=>{setMonth(next);setReview(undefined);});}
  function openDraft(record:Draft){guard(()=>{setTab('帳單');setReview({record,editing:false});});}
  function editBill(record:Bill){if(!busy)guard(()=>{setTab('帳單');setReview({record,editing:true});});}
  function addManualBill(){if(!busy)guard(async()=>{
    const result=await send('manual_draft',{month},'已建立草稿，請填入帳單資料。');
    if(result)openDraft(result.drafts[result.drafts.length-1]);
  });}
  /** A photographed bill: shrink, upload, then open a blank draft beside the photo. */
  async function addPhotoBill(file:File){
    setBusy(true);setUploading(true);setMessage('');
    try{
      const prepared=await prepareImage(file);
      if(prepared.file.size>UPLOAD_LIMIT_BYTES)throw new Error(`照片太大（${formatSize(prepared.file.size)}），請改用 JPEG 或縮小到 4 MB 以下再上傳。`);
      const body=new FormData();body.set('file',prepared.file);
      const response=await fetch('/api/attachments',{method:'POST',body});
      if(response.status===401){window.location.href='/login';return;}
      const result=await response.json().catch(()=>({error:response.status===413?'照片太大，請縮小後再上傳。':'照片上傳失敗，請稍後再試。'}));
      if(!response.ok)throw new Error(result.error);
      setUploading(false);setReading(true);
      // Read the photo when bill reading is set up; any failure falls back to typing it in.
      const read:{ok:boolean;skipped?:boolean;error?:string;reading?:{title?:string;amount?:number;due?:string;month?:string}}=await fetch(`/api/attachments/${result.id}/read`,{method:'POST'}).then(async answer=>({ok:answer.ok,...await answer.json().catch(()=>({}))})).catch(()=>({ok:false,error:'辨識失敗'}));
      setReading(false);setBusy(false);
      const fields=read.ok&&read.reading?read.reading:{};
      const found=fields.title!==undefined||fields.amount!==undefined||fields.due!==undefined;
      // File the bill under the month printed on it, not the month on screen.
      const billMonth=fields.month||month;
      const moved=billMonth!==month?`，帳單月份是 ${Number(billMonth.slice(0,4))} 年 ${Number(billMonth.slice(5))} 月，已切換到該月`:'';
      const note=read.skipped?'照片已上傳，請對照照片填寫帳單。（可在「設定」加入 Gemini API key 自動辨識）'
        :found?`已辨識照片內容${moved}，請核對後確認。`
        :`${read.error||'照片看不清楚'}，請對照照片填寫帳單。`;
      const ledger=await send('photo_draft',{month:billMonth,attachmentId:result.id,title:fields.title,amount:fields.amount,due:fields.due},note);
      if(billMonth!==month)setMonth(billMonth);
      const draft=ledger?.drafts.find(item=>item.attachmentId===result.id);if(draft)openDraft(draft);
    }catch(cause){setError(true);setMessage(cause instanceof Error?cause.message:'照片上傳失敗');}
    finally{setBusy(false);setUploading(false);setReading(false);}
  }
  const report=data&&month?summarize(data,month):undefined;
  const prevReport=data&&month?summarize(data,shiftMonth(month,-1)):undefined;
  const balanceDelta=report&&report.balance!==null&&prevReport&&prevReport.balance!==null?report.balance-prevReport.balance:null;
  const activeBills=data?.bills.filter(bill=>!bill.voidedOn)??[];
  const unpaid=activeBills.filter(needsPayment).sort((a,b)=>a.due.localeCompare(b.due));
  const monthlyBills=activeBills.filter(bill=>bill.month===month);
  const pending=data?.drafts.filter(draft=>draft.source!=='bank'&&draft.month===month)??[];
  const otherDrafts=data?.drafts.filter(draft=>draft.source==='bank'||draft.month!==month)??[];
  const expected=data?checklist(data,month):[];
  const missing=expected.filter(item=>!item.bill);
  const notStarted=expected.filter(item=>!item.bill&&!item.draft);
  const canComplete=missing.length===0&&pending.length===0;
  const investment=data?.investments?.[month];
  const scheduleCount=data?.schedules?.length??0;
  const monthlyTrend=data&&<MonthlyTrend month={month} totals={data.totals} onMonth={changeMonth}/>;
  const billGaps=[notStarted.length?`${notStarted.length} 份未收到`:'',pending.length?`${pending.length} 份待核對`:''].filter(Boolean).join('、');
  const steps=report?[
    {title:'設定固定帳單',done:scheduleCount>0,detail:scheduleCount?`已設定 ${scheduleCount} 項`:'例如卡費、電費，系統會提醒缺漏',action:'設定固定帳單',go:()=>navigate('帳單','fixed-settings')},
    {title:'本月帳單收齊',done:report.billsComplete,detail:report.billsComplete?'已確認收齊':billGaps?`還有 ${billGaps}`:monthlyBills.length===0?'還沒有帳單，先加入第一張，或確認本月無帳單':`已加入 ${monthlyBills.length} 份，待確認沒有缺漏`,action:'處理帳單',go:()=>navigate('帳單','month-checklist')},
    {title:'填寫投入與股息',done:report.investment!==null&&report.dividends!==null,detail:report.investment!==null&&report.dividends!==null?'已填寫':`${[report.investment===null?'投入':'',report.dividends===null?'股息':''].filter(Boolean).join('、')}待填寫`,action:'填寫投入與股息',go:()=>navigate('收入與投資','investment-amount')},
    {title:'確認薪資入帳',done:report.salaryReceived,detail:report.salaryReceived?'已入帳':'目前為預估',action:'填寫入帳日',go:()=>navigate('收入與投資','salary-received')},
  ]:[];
  const doneSteps=steps.filter(step=>step.done).length;
  const isEmptyLedger=scheduleCount===0&&monthlyBills.length===0&&pending.length===0&&activeBills.length===0;
  const nextStep=steps.find(step=>!step.done);
  const startCard=report&&isEmptyLedger&&<section className="panel start-card" aria-label="開始使用">
    <span className="icon-tile large"><Icon name="inbox"/></span>
    <div><h2>從第一張帳單開始</h2>
      <p>先設定每月固定會來的帳單（卡費、水電、管理費），系統就能提醒哪些還沒收到。也可以直接新增一張。</p>
      <div className="start-actions">
        <button className="primary" disabled={busy} onClick={()=>navigate('帳單','fixed-settings')}>先設定固定帳單</button>
        <button disabled={busy} onClick={addManualBill}>直接新增第一張帳單</button>
      </div></div>
  </section>;
  const progress=report&&<section className="panel progress" aria-label="本月進度">
    <div className="section-title"><h2>{monthLabel(month)}進度</h2><span className={'badge '+(doneSteps===steps.length?'done':'pending')}>{doneSteps}／{steps.length}</span></div>
    <div className="progress-bar" role="presentation">{steps.map(step=><span key={step.title} className={step.done?'filled':''}/>)}</div>
    <ol className="steps">{steps.map(step=><li key={step.title} className={step.done?'done':step===nextStep?'next':''}>
      <span className="step-mark" aria-hidden="true">{step.done?<Icon name="check"/>:null}</span>
      <div><b>{step.title}<span className="visually-hidden">{step.done?'（已完成）':'（未完成）'}</span></b><small>{step.detail}</small></div>
      {!step.done&&<button className={step===nextStep?'small':'small quiet'} disabled={busy} onClick={step.go}>{step.action}</button>}
    </li>)}</ol>
    {doneSteps===steps.length&&<p className="all-done"><Icon name="check"/>本月資料已完整。</p>}
  </section>;
  const blockers=[
    ...notStarted.map(item=>({id:`schedule-${item.id}`,label:`${item.title}（尚未收到）`})),
    ...pending.map(draft=>({id:`draft-${draft.id}`,label:`${draft.title||'未命名帳單'}（待核對）`})),
  ];
  const confirmation=report&&<div className={'month-confirm'+(report.billsComplete?' is-complete':'')} role="region" aria-label="本月資料完整度">
    <div><span className={'badge '+(report.billsComplete?'done':'pending')}>{report.billsComplete?'帳單已收齊':'帳單待確認'}</span>
      <small>{report.billsComplete?'新增或修改帳單會重新開啟確認。':!canComplete?`還有 ${billGaps}。`:'確認這個月沒有漏掉的帳單後按此（與是否繳款無關）。'}</small>
      {!report.billsComplete&&!canComplete&&blockers.length>0&&<ul className="missing-links">{blockers.map(blocker=><li key={blocker.id}><a href={'#'+blocker.id} onClick={event=>{event.preventDefault();setDestination({id:blocker.id});}}>{blocker.label}</a></li>)}</ul>}</div>
    <button className={report.billsComplete?'':'primary'} disabled={busy||(!report.billsComplete&&!canComplete)} onClick={()=>send('complete_month',{month,complete:!report.billsComplete},report.billsComplete?'已重新開啟本月帳單確認。':'已確認本月帳單收齊。')}>{report.billsComplete?'重新開啟確認':'本月帳單都已加入'}</button>
  </div>;
  const metrics=report&&[
    {label:'本月預計剩餘',value:report.balance===null?'資料未齊':money(report.balance),detail:report.balance===null?'帳單收齊、投入與股息填寫後顯示':balanceDelta===null?'收入－帳單－投入（不是銀行餘額）':balanceDelta===0?'與上個月相同':balanceDelta>0?'比上個月多 '+money(balanceDelta):'比上個月少 '+money(-balanceDelta),icon:'balance' as const},
    {label:report.salaryReceived&&report.dividends!==null?'實際收入':'收入',value:report.income===0&&!report.salaryReceived?'待填寫':money(report.income),detail:[report.salaryReceived?'薪資已入帳':report.salary?'薪資為預估':'尚未填寫薪資',report.dividends===null?'股息待填寫':''].filter(Boolean).join('，'),icon:'income' as const},
    {label:'帳單支出',value:report.hasBills||report.billsComplete?money(report.expenses):'資料未齊',detail:report.billsComplete?'帳單已收齊':'帳單尚未收齊',icon:'expense' as const},
    {label:'股票投入',value:report.investment===null?'待填寫':money(report.investment),detail:'本月新撥入投資',icon:'report' as const},
  ];
  const current=sections.find(item=>item.title===tab)!;

  return <div className="shell"><aside className="sidebar">
    <div className="brand"><span><Icon name="brand"/></span><div>家用帳本<small>HOUSEHOLD LEDGER</small></div></div>
    <nav aria-label="主要導覽">{sections.map(item=><button key={item.title} className={tab===item.title?'active':''} aria-current={tab===item.title?'page':undefined} disabled={busy} onClick={()=>navigate(item.title)}><Icon name={item.icon}/><span>{item.title}</span></button>)}</nav>
    <AccountMenu account={account} busy={busy} guard={guard} openSettings={()=>setPreferencesOpen(true)}/>
  </aside><SettingsDialog open={preferencesOpen} close={()=>setPreferencesOpen(false)}/><main>
    <header className="page-header">
      <div><h1>{current.heading}</h1><p className="page-sub">{current.subtitle}</p></div>
      {data&&report&&tab!=='總覽'&&tab!=='資產'&&<div className="month-nav" role="group" aria-label="切換月份">
        <button type="button" className="icon-button" aria-label="上個月" disabled={busy} onClick={()=>changeMonth(shiftMonth(month,-1))}>‹</button>
        <label className="month-picker"><Icon name="calendar"/><span aria-hidden="true">{month.slice(0,4)} 年 {monthLabel(month)}</span>
          <input aria-label="查看月份" type="month" value={month} min="2000-01" max="2099-12" disabled={busy} onClick={event=>{try{event.currentTarget.showPicker?.();}catch{}}} onChange={event=>changeMonth(event.target.value)}/></label>
        <button type="button" className="icon-button" aria-label="下個月" disabled={busy} onClick={()=>changeMonth(shiftMonth(month,1))}>›</button>
        {today&&month!==today.slice(0,7)&&<button type="button" className="text-button" disabled={busy} onClick={()=>changeMonth(today.slice(0,7))}>回到本月</button>}
      </div>}
    </header>
    {message&&<div className={'notice floating-notice '+(error?'error':'')}><span role={error?'alert':'status'}>{message}</span><button aria-label="關閉提示" onClick={()=>setMessage('')}><Icon name="close"/></button></div>}
    {!data&&!message&&<p className="loading" role="status">載入中…</p>}
    {!data&&error&&message&&<div className="panel load-error" role="alert"><p>{message}</p><button className="primary" onClick={()=>window.location.reload()}>重新載入</button></div>}
    {data&&report&&<>
      {tab==='總覽'&&<ImportsPanel onImported={refreshAfterImport}/>}
      {tab==='總覽'&&<div className="overview-layout">
        <CashflowOverview key={refreshKey}/>
        <section className="panel" aria-label="未繳帳單"><div className="section-title"><h2>未繳帳單 <span className="count">{unpaid.length}</span></h2>{unpaid.length>0&&<small><span className="nowrap">合計 {money(unpaid.reduce((sum,bill)=>sum+bill.amount,0))}</span> · <span className="nowrap">最近期限 {unpaid[0].due}</span></small>}</div>
          {!unpaid.length&&<p className="empty-state">目前沒有待繳帳單。</p>}<div className="bill-rows"><BillList bills={unpaid} busy={busy} send={send} edit={editBill} showMonth/></div></section>
      </div>}
      {tab==='資產'&&<div className="assets-layout"><AssetsOverview key={refreshKey}/></div>}
      {tab==='帳單'&&<div className="bills-layout">
        <div className="bills-side">
          {metrics&&<section className="panel stats" aria-label="每月收支">{metrics.map(item=><article className={'metric '+item.icon} key={item.label}>
            <div className="metric-title"><p>{item.label}</p><span className="icon-tile"><Icon name={item.icon}/></span></div><strong className={item.value.startsWith('NT$')?'':'unknown'}>{item.value}</strong><small>{item.detail}</small></article>)}</section>}
          {progress}
        </div>
        <div className="bills-main">
          {startCard}
          {settingsOpen&&<ScheduleSettings data={data} month={month} busy={busy} send={send} close={()=>setSettingsOpen(false)} next={()=>{setSettingsOpen(false);setDestination({id:'month-checklist'});}}/>}
          {review&&<BillEditor key={review.record.id+'-'+review.editing} record={review.record} editing={review.editing} data={data} busy={busy} send={send} close={()=>setReview(undefined)}/>}
          <section id="month-checklist" className="panel month-bills" aria-label="本月帳單">
            <div className="section-title wrap"><div><h2 tabIndex={-1}>{monthLabel(month)}帳單</h2>
              <small>{[scheduleCount?`固定帳單已收到 ${expected.length-missing.length}／${expected.length} 份`:'',`已計入 ${money(report.expenses)}`].filter(Boolean).join(' · ')}</small></div>
              <div className="toolbar">
                <button className="primary" disabled={busy} onClick={addManualBill}><Icon name="plus"/>新增帳單</button>
                <label className={'button upload-button'+(busy?' is-disabled':'')}><Icon name="camera"/>{uploading?'照片上傳中…':reading?'正在辨識帳單…':'上傳帳單照片'}
                  <input type="file" className="visually-hidden" disabled={busy} accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                    onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)guard(()=>addPhotoBill(file));}}/></label>
                <button disabled={busy} aria-expanded={settingsOpen} onClick={()=>settingsOpen?guard(()=>setSettingsOpen(false),document.querySelector<HTMLFormElement>('#fixed-settings form')):navigate('帳單','fixed-settings')}>固定帳單設定（{scheduleCount}）</button>
              </div></div>
            <MonthBills data={data} month={month} busy={busy} send={send} openDraft={openDraft} editBill={editBill}/>
            {confirmation}
          </section>
          {otherDrafts.length>0&&<section id="pending-bills" className="panel" aria-label="其他待處理"><h2 tabIndex={-1}>其他月份待處理 <span className="count">{otherDrafts.length}</span></h2>
            <div className="bill-rows">{otherDrafts.map(draft=><DraftRow key={draft.id} draft={draft} busy={busy} showMonth open={()=>openDraft(draft)}/>)}</div></section>}
          {monthlyTrend}
          <details className="panel removed"><summary>已移除清單（{data.bills.filter(b=>b.voidedOn).length}）</summary><div className="bill-rows"><BillList bills={data.bills.filter(b=>b.voidedOn)} busy={busy} send={send} edit={editBill} showMonth/></div></details>
        </div>
      </div>}
      {tab==='收入與投資'&&<section id="investment-form" className="panel income-form" aria-label="本月收入與投資">
        <div className="section-title"><h2>{monthLabel(month)}收入與投資</h2><span className={'badge '+(report.salaryReceived?'done':'pending')}>{report.salaryReceived?'薪資已入帳':'薪資為預估'}</span></div>
        <p>還不確定的金額可以留白；確定沒有，請填 0。</p>
        <TrackedForm key={month+'-income'} className="income-grid" onSave={async form=>!!await send('month_income',{month,salary:Number(form.get('salary')),receivedOn:form.get('receivedOn'),
          amount:optionalAmount(form.get('amount')),dividends:optionalAmount(form.get('dividends'))},'已儲存本月收入與投資。')}>
          <fieldset><legend><span className="icon-tile"><Icon name="income"/></span>薪資</legend>
            <label>薪資金額<input name="salary" type="number" inputMode="numeric" min="0" max="999999999" step="1" required defaultValue={report.salary||''} placeholder="例如 68000"/></label>
            <small className="field-hint">只能填數字，不用加逗號或 NT$</small>
            <label>實際入帳日（未入帳留白）<input id="salary-received" name="receivedOn" type="date" max={today} defaultValue={data.salaryReceipts?.[month]??''}/></label>
          </fieldset>
          <fieldset><legend><span className="icon-tile"><Icon name="report"/></span>投資</legend>
            <label>本月新投入<input id="investment-amount" name="amount" type="number" inputMode="numeric" min="0" max="999999999" step="1" placeholder="待填寫" defaultValue={investment?.amount??''}/></label>
            <label>本月股息<input name="dividends" type="number" inputMode="numeric" min="0" max="999999999" step="1" placeholder="待填寫" defaultValue={investment?.dividends??''}/></label>
          </fieldset>
          <details className="help"><summary>怎麼填？</summary>
            <p>薪資：{data.salary?`預設月薪 ${money(data.salary)}，可逐月修改`:'每月填一次實際薪資'}；填入實際入帳日才算已入帳。</p>
            <p>投入：本月從生活資金新撥入投資的金額；賣出後再買進不重複計入。例如轉 10,000 元到證券帳戶就填 10,000。</p>
            <p>股息：本月實際收到的股息總額。</p>
          </details>
          <div className="form-actions"><button disabled={busy} className="primary">儲存收入與投資</button></div>
        </TrackedForm>
      </section>}
    </>}
  </main></div>;
}
