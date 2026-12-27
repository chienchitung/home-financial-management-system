import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cashflowYears, emergencyMonths, monthIncome, summarizeCashflow, type CashflowData, type CashflowMonth, type CashIncome, type CashSpend, type Range } from '../lib/cashflow';
import { money } from '../lib/summary';
import { Icon } from './icons';

const monthLabel = (value: string) => `${Number(value.slice(5))} 月`;
const periodLabel = (from: string, through: string) =>
  from.slice(0, 4) === through.slice(0, 4) ? `${from.slice(0, 4)} 年 ${monthLabel(from)}–${monthLabel(through)}` : `${from} 至 ${through}`;
/** Short amount for axis labels and ranges: 43,200 → 4.3 萬. */
const short = (value: number) => Math.abs(value) >= 10000 ? `${(value / 10000).toFixed(Math.abs(value) >= 100000 ? 0 : 1)} 萬` : new Intl.NumberFormat('zh-TW').format(value);
const percent = (value: number) => `${Math.round(value * 100)}%`;

export function CashflowOverview() {
  const [data, setData] = useState<CashflowData>();
  const [failed, setFailed] = useState('');
  /** A calendar year such as '2025', or undefined for the most recent 12 months. */
  const [year, setYear] = useState<string>();
  const load = () => fetch('/api/cashflow', { cache: 'no-store' }).then(async response => {
    if (response.status === 401) { window.location.href = '/login'; return; }
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error);
    setData(result);
  }).catch(cause => setFailed((cause instanceof Error && cause.message) || '讀取收支資料失敗，請稍後再試。'));
  useEffect(() => { load(); }, []);

  if (failed) return <section className="panel" role="alert"><p>{failed}</p></section>;
  if (!data) return <p className="loading" role="status">載入收支資料中…</p>;
  if (!data.available) return <Empty title="還沒有對帳單資料" text="匯入銀行與信用卡對帳單後，這裡會顯示平均每月收入、支出與結餘。"/>;
  const years = cashflowYears(data);
  const summary = summarizeCashflow(data, year ?? 12);
  if (!summary) return <Empty title="資料還不完整" text="目前還沒有任何一個月份的所有對帳單都已匯入。"/>;
  const count = summary.months.length;
  const incomplete = data.months.filter(row => !row.complete && (year ? row.month.startsWith(`${year}-`) : row.month > summary.through));
  // The emergency fund is measured against recent spending whichever period is shown.
  const cover = emergencyMonths(data.cash, summarizeCashflow(data)?.daily.average ?? 0);
  // One scale for all three ranges, so their positions can be compared at a glance.
  const scale = { min: Math.min(0, summary.surplus.min), max: Math.max(summary.income.max, summary.daily.max, summary.surplus.max) };

  return <>
    {years.length > 1 && <div className="period-switch" role="group" aria-label="計算期間">
      <button type="button" aria-pressed={!year} onClick={() => setYear(undefined)}>近 12 個月</button>
      <YearStepper years={years} year={year} onChange={setYear}/>
    </div>}
    <section className="panel summary" aria-label="平均每月收支">
      <div className="summary-head">
        <div><h2>平均每月</h2>
          <small>依 {periodLabel(summary.from, summary.through)}，共 {count} 個月的對帳單計算
            {incomplete.length > 0 && <>；{incomplete.map(row => monthLabel(row.month)).join('、')}還沒齊，暫不計入</>}。</small></div>
      </div>
      <div className="summary-grid">
        <Figure tone="income" icon="income" title="經常性收入" range={summary.income} scale={scale}
          note={`固定薪資 ${money(summary.salary)}，股息約 ${money(summary.investIncome)}`}/>
        <Figure tone="expense" icon="expense" title="日常支出" range={summary.daily} scale={scale} note="不含大額一次性支出與投資"/>
        <Figure tone="surplus" icon="balance" title="結餘" range={summary.surplus} scale={scale} note="經常性收入扣掉日常支出"/>
      </div>
      <dl className="summary-facts">
        {summary.salarySavingRate !== undefined && <div><dt>薪資儲蓄率</dt><dd className={summary.salarySavingRate < 0 ? 'negative' : ''}>{percent(summary.salarySavingRate)}</dd>
          <small>薪資扣掉日常支出，不含股息與一次性收支</small></div>}
        {summary.actualSavingRate !== undefined && <div><dt>實際儲蓄率</dt><dd className={summary.actualSavingRate < 0 ? 'negative' : ''}>{percent(summary.actualSavingRate)}</dd>
          <small>所有收入扣掉所有支出，含年終、獎金與大額支出</small></div>}
        {cover !== undefined && data.cash && <div><dt>緊急預備金</dt><dd className={cover < 6 ? 'negative' : ''}>{cover.toFixed(1)} 個月</dd>
          <small>{monthLabel(data.cash.month)}底存款 {money(data.cash.amount)} ÷ 近 12 個月平均日常支出</small></div>}
      </dl>
    </section>
    <section className="panel" aria-labelledby="monthly-chart-title">
      <div className="section-title wrap"><div><h2 id="monthly-chart-title">每月收入與支出</h2>
        <small>虛線是平均；一次性收入疊在經常性收入上方、大額支出疊在日常支出上方，超出圖表的標示金額。</small></div></div>
      <MonthlyBars months={summary.months} income={summary.income.average} daily={summary.daily.average}/>
      <details className="month-table"><summary>查看每月數字</summary><MonthTable months={summary.months}/></details>
    </section>
    {/* Where the money went: daily and one-off spending. */}
    <div className="overview-split spending">
      {summary.dailyGroups.length > 0 && <section className="panel" aria-labelledby="daily-groups-title">
        <div className="section-title"><h2 id="daily-groups-title">日常支出花在哪裡</h2><strong className="figure">每月 {money(summary.daily.average)}</strong></div>
        <small>每類的每月平均與占比；「現金與儲值」是提款與電子錢包儲值，看不到最後花在哪裡。</small>
        <ul className="group-list daily-groups">{summary.dailyGroups.map(group => {
          const total = summary.dailyGroups.reduce((sum, entry) => sum + entry.amount, 0);
          return <li key={group.label}><div><span>{group.label}</span><b>{money(Math.round(group.amount / count))}<small>{percent(group.amount / total)}</small></b></div>
            <span className="share" aria-hidden="true"><span style={{ width: percent(group.amount / total) }}/></span></li>;
        })}</ul>
      </section>}
      <section className="panel" aria-labelledby="oneoff-title">
        <div className="section-title"><h2 id="oneoff-title">大額一次性支出</h2><strong className="figure">{money(summary.oneoffTotal)}</strong></div>
        <small>期間合計，不計入日常支出平均。</small>
        {summary.oneoffGroups.length ? <ul className="group-list">{summary.oneoffGroups.map(group =>
          <li key={group.label}><div><span>{group.label}</span><b>{money(group.amount)}</b></div>
            <span className="share" aria-hidden="true"><span style={{ width: percent(group.amount / summary.oneoffTotal) }}/></span></li>)}</ul>
          : <p className="empty-state">這段期間沒有大額支出。</p>}
        {data.cashSpend && <CashEditor kind="spend" items={data.cashSpend} onChanged={load}/>}
      </section>
    </div>
    <div className="overview-split extras">
      <section className="panel" aria-labelledby="onetime-income-title">
        <div className="section-title"><h2 id="onetime-income-title">一次性收入</h2><strong className="figure income">{money(summary.onetimeIncome)}</strong></div>
        <small>年終、獎金、稿費、退稅等期間合計，不計入經常性收入平均。</small>
        {summary.onetimeIncomeGroups.length ? <ul className="group-list income">{summary.onetimeIncomeGroups.map(group =>
          <li key={group.label}><div><span>{group.label}</span><b>{money(group.amount)}</b></div>
            <span className="share" aria-hidden="true"><span style={{ width: percent(group.amount / summary.onetimeIncome) }}/></span></li>)}</ul>
          : <p className="empty-state">這段期間沒有一次性收入。</p>}
        {data.cashIncome && <CashEditor kind="income" items={data.cashIncome} onChanged={load}/>}
      </section>
      <section className="panel" aria-labelledby="invest-title">
        <div className="section-title"><h2 id="invest-title">投資淨投入</h2><strong className="figure">{money(summary.investedTotal)}</strong></div>
        <small>買進減賣出的期間合計，不算支出。</small>
        <dl className="facts">
          <div><dt>平均每月淨投入</dt><dd>{money(Math.round(summary.investedTotal / count))}</dd></div>
          {summary.dcaTotal !== undefined && <div><dt>平均每月定期定額</dt><dd>{money(Math.round(summary.dcaTotal / count))}</dd></div>}
          {summary.boughtTotal !== undefined && <div><dt>平均每月買進</dt><dd>{money(Math.round(summary.boughtTotal / count))}<small>含單筆，未扣賣出</small></dd></div>}
          <div><dt>平均每月股息</dt><dd>{money(summary.investIncome)}</dd></div>
        </dl>
      </section>
    </div>
  </>;
}

const CASH_TEXT = {
  income: { title: '現金收入', saved: '已記下這筆現金收入。', placeholder: '例如：講師費', url: '/api/cash-income',
    hint: '沒有進銀行的收入（例如現金領的講師費）記在這裡，會算進那個月的一次性收入。' },
  spend: { title: '現金大額支出', saved: '已記下這筆現金支出。', placeholder: '例如：手機', url: '/api/cash-spend',
    hint: '用現金付的大筆支出記在這裡。從銀行領的現金已算在那個月的日常支出（現金與儲值），記下後會移到大額支出，總支出不變；月份請選領錢的那個月。' },
};

/**
 * Cash never shows what it was for on a statement, so cash income and large cash purchases are entered here by hand.
 */
function CashEditor({ kind, items, onChanged }: { kind: 'income' | 'spend'; items: (CashIncome | CashSpend)[]; onChanged: () => Promise<void> }) {
  const text = CASH_TEXT[kind];
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const thisMonth = new Date().toISOString().slice(0, 7);
  const call = async (url: string, init: RequestInit, done: string) => {
    setBusy(true); setMessage('');
    try {
      const response = await fetch(url, init);
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '儲存失敗，請稍後再試。');
      await onChanged(); setMessage(done); return true;
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : '儲存失敗，請稍後再試。'); return false; }
    finally { setBusy(false); }
  };
  return <details className="cash-income">
    <summary>{text.title}{items.length > 0 && `（${items.length} 筆）`}</summary>
    <small>{text.hint}</small>
    {items.length > 0 && <ul className="cash-income-list">{items.map(item => <li key={item.id}>
      <span>{item.month.slice(0, 4)} 年 {monthLabel(item.month)}・{item.label}{'fromBank' in item && !item.fromBank && <small>（未經銀行）</small>}</span><b>{money(item.amount)}</b>
      <button type="button" className="small danger-text" disabled={busy} aria-label={`刪除 ${item.month} ${item.label}`}
        onClick={() => { if (window.confirm(`刪除「${item.label} ${money(item.amount)}」？`)) call(`${text.url}?id=${item.id}`, { method: 'DELETE' }, '已刪除。'); }}>刪除</button>
    </li>)}</ul>}
    <form className="cash-income-form" onSubmit={async event => {
      event.preventDefault(); const form = event.currentTarget; const values = new FormData(form);
      const saved = await call(text.url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month: values.get('month'), label: values.get('label'), amount: Number(values.get('amount')),
          ...(kind === 'spend' ? { fromBank: values.get('source') !== 'cash' } : {}) }) }, text.saved);
      if (saved) form.reset();
    }}>
      <label>月份<input name="month" type="month" required max={thisMonth} defaultValue={thisMonth}/></label>
      <label>項目<input name="label" required maxLength={40} placeholder={text.placeholder}/></label>
      <label>金額<input name="amount" type="number" inputMode="numeric" min="1" max="999999999" step="1" required/></label>
      {kind === 'spend' && <label>錢從哪來<select name="source" defaultValue="bank">
        <option value="bank">從銀行領的現金</option><option value="cash">手上的現金收入</option></select></label>}
      <button className="primary" disabled={busy}>新增</button>
    </form>
    {message && <p className="cash-income-message" role="status">{message}</p>}
  </details>;
}

function Empty({ title, text }: { title: string; text: string }) {
  return <section className="panel overview-empty" aria-label="收支概況">
    <span className="icon-tile large"><Icon name="report"/></span>
    <div><h2>{title}</h2><p>{text}</p></div>
  </section>;
}

function Figure({ tone, icon, title, range, scale, note }: {
  tone: string; icon: 'income' | 'expense' | 'balance'; title: string; range: Range; scale: { min: number; max: number }; note: string;
}) {
  const at = (value: number) => `${((value - scale.min) / (scale.max - scale.min || 1)) * 100}%`;
  return <article className={'figure-card ' + tone}>
    <div className="metric-title"><p>{title}</p><span className="icon-tile"><Icon name={icon}/></span></div>
    <strong>{money(range.average)}</strong>
    <div className="range-bar" aria-hidden="true">
      <span className="span" style={{ left: at(range.min), width: `calc(${at(range.max)} - ${at(range.min)})` }}/>
      <span className="mark" style={{ left: at(range.average) }}/>
    </div>
    <p className="range">每月 {short(range.min)} – {short(range.max)}</p>
    <small>{note}</small>
  </article>;
}

function MonthlyBars({ months, income, daily }: { months: CashflowMonth[]; income: number; daily: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(720);
  useEffect(() => {
    const element = box.current; if (!element) return;
    const observer = new ResizeObserver(() => setAvailable(element.clientWidth));
    observer.observe(element); return () => observer.disconnect();
  }, []);
  /** The month under the pointer, or tapped/focused on touch and keyboard. */
  const [active, setActive] = useState<number | null>(null);
  // A tapped month stays open until the user taps or clicks anywhere outside the bars (phones have no hover to leave).
  useEffect(() => {
    if (active === null) return;
    const close = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest('.bar-hit, .bar-tip')) setActive(null);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setActive(null); };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape); };
  }, [active]);
  const height = 244, top = 26, bottom = 218, left = 44, right = 34;
  // Fill the width exactly: the chart is drawn at 1:1, so the hover areas (HTML, in pixels)
  // line up with the bars (SVG). Only very long periods scroll sideways.
  const slot = Math.max(18, (available - left - right) / months.length);
  const narrow = slot < 44;
  const width = left + slot * months.length + right;
  // Scale to the everyday figures; a renovation month would otherwise flatten every other bar.
  // One-off spending above the scale is cut off and labelled with its amount.
  const max = Math.max(1, ...months.flatMap(row => [monthIncome(row), row.dailySpend])) * 1.08;
  const magnitude = 10 ** Math.floor(Math.log10(max / 4));
  const step = Math.ceil(max / 4 / magnitude) * magnitude;
  const ceiling = step * 4;
  const y = (value: number) => bottom - Math.min(ceiling, Math.max(0, value)) / ceiling * (bottom - top);
  const bar = Math.min(26, Math.max(7, (slot - 12) / 2));
  const end = left + slot * months.length;
  const cutLabel = (value: number) => narrow ? short(value).replace(' ', '') : short(value);
  // Keep the two "平均" labels apart when the averages are close.
  const gap = y(daily) - y(income);
  const dailyLabel = y(daily) + (Math.abs(gap) < 13 ? (gap >= 0 ? 13 - gap : -(13 + gap)) : 0);
  const label = months.map(tipText).join('；');
  return <div className="bars-wrap">
    <ul className="legend" aria-hidden="true"><li className="income">經常性收入</li><li className="onetime">一次性收入</li><li className="daily">日常支出</li><li className="oneoff">大額支出</li><li className="avg">平均</li></ul>
    <div className="bars-scroll" ref={box}>
      <svg className="bars" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={label}>
        {[0, 1, 2, 3, 4].map(tick => <g key={tick}>
          <line x1={left} x2={end} y1={y(step * tick)} y2={y(step * tick)} className={tick ? 'grid' : 'axis'}/>
          <text x={left - 8} y={y(step * tick) + 4} textAnchor="end">{short(step * tick)}</text>
        </g>)}
        {months.map((row, index) => {
          const x = left + slot * index + (slot - bar * 2 - 3) / 2;
          return <g key={row.month} className={'month' + (active === index ? ' active' : '')}>
            <rect className="hit" x={left + slot * index} y={top} width={slot} height={bottom - top} rx="6"/>
            <rect className="income" x={x} y={y(monthIncome(row))} width={bar} height={bottom - y(monthIncome(row))} rx="3"/>
            {row.onetimeIncome > 0 && <rect className="onetime" x={x} y={y(monthIncome(row) + row.onetimeIncome)} width={bar} height={Math.max(0, y(monthIncome(row)) - y(monthIncome(row) + row.onetimeIncome) - 1.5)} rx="3"/>}
            {monthIncome(row) + row.onetimeIncome > ceiling && <>
              <rect className="cut" x={x - 1} y={top + 7} width={bar + 2} height="3"/>
              <text className={'cut-label income' + (narrow ? ' narrow' : '')} x={x + bar / 2} y={top - 6} textAnchor="middle">{cutLabel(row.onetimeIncome)}</text></>}
            <rect className="daily" x={x + bar + 3} y={y(row.dailySpend)} width={bar} height={bottom - y(row.dailySpend)} rx="3"/>
            {row.oneoffSpend > 0 && <rect className="oneoff" x={x + bar + 3} y={y(row.dailySpend + row.oneoffSpend)} width={bar} height={Math.max(0, y(row.dailySpend) - y(row.dailySpend + row.oneoffSpend) - 1.5)} rx="3"/>}
            {row.dailySpend + row.oneoffSpend > ceiling && <>
              <rect className="cut" x={x + bar + 2} y={top + 7} width={bar + 2} height="3"/>
              <text className={'cut-label' + (narrow ? ' narrow' : '')} x={x + bar + 3 + bar / 2} y={top - 6} textAnchor="middle">{cutLabel(row.oneoffSpend)}</text></>}
            <text x={left + slot * index + slot / 2} y={height - 6} textAnchor="middle">{narrow ? Number(row.month.slice(5)) : monthLabel(row.month)}</text>
          </g>;
        })}
        <line className="average income" x1={left} x2={end} y1={y(income)} y2={y(income)}/>
        <text className="average-label income" x={end + 4} y={y(income) + 4}>平均</text>
        <line className="average daily" x1={left} x2={end} y1={y(daily)} y2={y(daily)}/>
        <text className="average-label daily" x={end + 4} y={dailyLabel + 4}>平均</text>
      </svg>
      <div className="bars-hits" style={{ width }} role="group" aria-label="每月金額，移到或點選月份查看">
        {months.map((row, index) => <button key={row.month} type="button" className="bar-hit"
          style={{ left: left + slot * index, width: slot, top, height: bottom - top }}
          aria-label={tipText(row)} aria-describedby={active === index ? 'bar-tip' : undefined}
          onPointerEnter={event => { if (event.pointerType === 'mouse') setActive(index); }}
          onPointerLeave={event => { if (event.pointerType === 'mouse') setActive(current => current === index ? null : current); }}
          onFocus={() => setActive(index)} onBlur={() => setActive(current => current === index ? null : current)}
          onClick={() => setActive(index)}/>)}
        {active !== null && months[active] && <Tip row={months[active]} top={top} scroller={box}
          left={left + slot * active} right={left + slot * (active + 1)} flip={left + slot * active + slot / 2 > width / 2}/>}
      </div>
    </div>
  </div>;
}

/** Everything that came in minus everything that went out (investments aside). */
const monthSurplus = (row: CashflowMonth) => monthIncome(row) + row.onetimeIncome - row.dailySpend - row.oneoffSpend;
const tipText = (row: CashflowMonth) =>
  `${row.month.slice(0, 4)} 年 ${monthLabel(row.month)}：經常性收入 ${money(monthIncome(row))}`
  + (row.onetimeIncome ? `，一次性收入 ${money(row.onetimeIncome)}` : '') + `，日常支出 ${money(row.dailySpend)}`
  + (row.oneoffSpend ? `，大額支出 ${money(row.oneoffSpend)}` : '') + `，結餘 ${money(monthSurplus(row))}`;

/** Card beside the hovered month (on the side with more room), so it never hides that month's bars or leaves the chart. */
/**
 * Card beside the month: on the side with more room, and when neither side has room (middle months on a phone)
 * shifted just enough to stay inside the visible part of the chart, so it is never cut off.
 */
function Tip({ row, top, left, right, flip, scroller }: {
  row: CashflowMonth; top: number; left: number; right: number; flip: boolean; scroller: React.RefObject<HTMLDivElement | null>;
}) {
  const surplus = monthSurplus(row);
  const card = useRef<HTMLDivElement>(null);
  const [x, setX] = useState<number | null>(null);
  useLayoutEffect(() => {
    const width = card.current?.offsetWidth ?? 0, view = scroller.current;
    const start = (view?.scrollLeft ?? 0) + 4, end = (view ? view.scrollLeft + view.clientWidth : Infinity) - 4;
    const beside = flip ? [left - 6 - width, right + 6] : [right + 6, left - 6 - width];
    const fits = beside.find(value => value >= start && value + width <= end);
    setX(fits ?? Math.max(start, Math.min(end - width, (left + right) / 2 - width / 2)));
  }, [row, left, right, flip, scroller]);
  return <div ref={card} id="bar-tip" className="bar-tip" role="tooltip" style={{ left: x ?? 0, top, visibility: x === null ? 'hidden' : undefined }}>
    <b>{row.month.slice(0, 4)} 年 {monthLabel(row.month)}</b>
    <dl>
      <div className="income"><dt>經常性收入</dt><dd>{money(monthIncome(row))}</dd></div>
      {row.onetimeIncome > 0 && <div className="onetime"><dt>一次性收入</dt><dd>{money(row.onetimeIncome)}</dd></div>}
      <div className="daily"><dt>日常支出</dt><dd>{money(row.dailySpend)}</dd></div>
      {row.oneoffSpend > 0 && <div className="oneoff"><dt>大額支出</dt><dd>{money(row.oneoffSpend)}</dd></div>}
      <div className={'total' + (surplus < 0 ? ' negative' : '')}><dt>結餘</dt><dd>{money(surplus)}</dd></div>
    </dl>
  </div>;
}

function MonthTable({ months }: { months: CashflowMonth[] }) {
  return <div className="table-scroll"><table className="data-table">
    <thead><tr><th scope="col">月份</th><th scope="col">經常性收入</th><th scope="col">一次性收入</th><th scope="col">日常支出</th><th scope="col">大額支出</th><th scope="col">結餘</th><th scope="col">投資淨投入</th></tr></thead>
    <tbody>{months.map(row => <tr key={row.month}><th scope="row">{row.month}</th><td>{money(monthIncome(row))}</td><td>{row.onetimeIncome ? money(row.onetimeIncome) : '—'}</td><td>{money(row.dailySpend)}</td>
      <td>{row.oneoffSpend ? money(row.oneoffSpend) : '—'}</td><td>{money(monthSurplus(row))}</td><td>{money(row.invested)}</td></tr>)}</tbody>
  </table></div>;
}

/** One row whatever the number of years: arrows step a year, the menu jumps to any. Years run newest first. */
function YearStepper({ years, year, onChange }: { years: string[]; year?: string; onChange: (year: string) => void }) {
  const index = year ? years.indexOf(year) : -1;
  const older = year ? years[index + 1] : years[0];
  const newer = index > 0 ? years[index - 1] : undefined;
  return <div className={year ? 'year-stepper active' : 'year-stepper'}>
    <button type="button" aria-label="上一年" disabled={!older} onClick={() => older && onChange(older)}>‹</button>
    <select aria-label="年份" value={year ?? ''} onChange={event => onChange(event.target.value)}>
      {!year && <option value="" disabled hidden>選擇年份</option>}
      {years.map(option => <option key={option} value={option}>{option} 年</option>)}
    </select>
    <button type="button" aria-label="下一年" disabled={!newer} onClick={() => newer && onChange(newer)}>›</button>
  </div>;
}
