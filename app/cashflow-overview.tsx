import { useEffect, useRef, useState } from 'react';
import { monthIncome, summarizeCashflow, type CashflowData, type CashflowMonth, type Range } from '../lib/cashflow';
import { money } from '../lib/summary';
import { Icon } from './icons';

const monthLabel = (value: string) => `${Number(value.slice(5))} 月`;
const periodLabel = (from: string, through: string) =>
  from.slice(0, 4) === through.slice(0, 4) ? `${from.slice(0, 4)} 年 ${monthLabel(from)}–${monthLabel(through)}` : `${from} 至 ${through}`;
/** Short amount for axis labels and narrow cells: 43,200 → 4.3 萬. */
const short = (value: number) => Math.abs(value) >= 10000 ? `${(value / 10000).toFixed(Math.abs(value) >= 100000 ? 0 : 1)} 萬` : new Intl.NumberFormat('zh-TW').format(value);

export function CashflowOverview() {
  const [data, setData] = useState<CashflowData>();
  const [failed, setFailed] = useState('');
  useEffect(() => {
    fetch('/api/cashflow').then(async response => {
      if (response.status === 401) { window.location.href = '/login'; return; }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error);
      setData(result);
    }).catch(cause => setFailed((cause instanceof Error && cause.message) || '讀取收支資料失敗，請稍後再試。'));
  }, []);

  if (failed) return <section className="panel" role="alert"><p>{failed}</p></section>;
  if (!data) return <p role="status">載入收支資料中…</p>;
  if (!data.available) return <section className="panel empty-state" aria-label="收支概況">
    <h2>還沒有對帳單資料</h2><p>匯入銀行與信用卡對帳單後，這裡會顯示平均每月收入與支出。</p></section>;
  const summary = summarizeCashflow(data);
  if (!summary) return <section className="panel empty-state" aria-label="收支概況">
    <h2>資料還不完整</h2><p>目前還沒有任何一個月份的所有對帳單都已匯入。</p></section>;
  const count = summary.months.length;
  const incomplete = data.months.filter(row => !row.complete && row.month > summary.through);

  return <>
    <p className="overview-scope">依 {periodLabel(summary.from, summary.through)}，共 {count} 個月的銀行與信用卡對帳單計算。
      {incomplete.length > 0 && `${incomplete.map(row => monthLabel(row.month)).join('、')}對帳單還沒齊，暫不計入。`}</p>
    <section className="overview-cards" aria-label="平均每月收支">
      <Card tone="income" icon="income" title="平均月收入" range={summary.income}
        note={`薪資平均 ${money(summary.salary)}，股息平均 ${money(summary.investIncome)}`}/>
      <Card tone="expense" icon="expense" title="平均日常支出" range={summary.daily} note="不含大額一次性支出與投資"/>
      <Card tone="surplus" icon="balance" title="平均每月結餘" range={summary.surplus} note="收入扣掉日常支出"/>
    </section>
    <section className="panel" aria-labelledby="monthly-chart-title">
      <div className="section-title wrap"><div><h2 id="monthly-chart-title">每月收入與支出</h2><small>大額支出疊在日常支出上方，方便看出哪幾個月特別高。</small></div></div>
      <MonthlyBars months={summary.months}/>
      <details className="month-table"><summary>查看每月數字</summary><MonthTable months={summary.months}/></details>
    </section>
    <div className="overview-split">
      <section className="panel" aria-labelledby="oneoff-title">
        <div className="section-title"><h2 id="oneoff-title">大額一次性支出</h2><strong className="figure">{money(summary.oneoffTotal)}</strong></div>
        <small>期間合計，不計入日常支出平均。</small>
        {summary.oneoffGroups.length ? <ul className="group-list">{summary.oneoffGroups.map(group =>
          <li key={group.label}><span>{group.label}</span><b>{money(group.amount)}</b></li>)}</ul>
          : <p className="empty-state">這段期間沒有大額支出。</p>}
      </section>
      <section className="panel" aria-labelledby="invest-title">
        <div className="section-title"><h2 id="invest-title">投資淨投入</h2><strong className="figure">{money(summary.investedTotal)}</strong></div>
        <small>買進減賣出，期間合計；平均每月 {money(Math.round(summary.investedTotal / count))}。不算支出。</small>
        {summary.onetimeIncome > 0 && <p className="side-fact">另有一次性收入 {money(summary.onetimeIncome)}，例如家人贈與，不計入平均月收入。</p>}
      </section>
    </div>
  </>;
}

function Card({ tone, icon, title, range, note }: { tone: string; icon: 'income' | 'expense' | 'balance'; title: string; range: Range; note: string }) {
  return <article className={'overview-card ' + tone}>
    <div className="metric-title"><p>{title}</p><span className="icon-tile"><Icon name={icon}/></span></div>
    <strong>{money(range.average)}</strong>
    <p className="range">每月約 {short(range.min)} – {short(range.max)}</p>
    <small>{note}</small>
  </article>;
}

function MonthlyBars({ months }: { months: CashflowMonth[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(720);
  useEffect(() => {
    const element = box.current; if (!element) return;
    const observer = new ResizeObserver(() => setAvailable(element.clientWidth));
    observer.observe(element); return () => observer.disconnect();
  }, []);
  const height = 220, top = 12, bottom = 196, left = 44;
  // Fit every month on screen; only very long periods scroll sideways.
  const slot = Math.min(72, Math.max(26, (available - left - 8) / months.length));
  const narrow = slot < 44;
  const width = left + slot * months.length + 8;
  const max = Math.max(1, ...months.flatMap(row => [monthIncome(row), row.dailySpend + row.oneoffSpend]));
  const magnitude = 10 ** Math.floor(Math.log10(max / 4));
  const step = Math.ceil(max / 4 / magnitude) * magnitude;
  const ceiling = step * 4;
  const y = (value: number) => bottom - Math.max(0, value) / ceiling * (bottom - top);
  const bar = Math.min(22, Math.max(8, (slot - 10) / 2));
  const label = months.map(row => `${monthLabel(row.month)}：收入 ${money(monthIncome(row))}，日常支出 ${money(row.dailySpend)}${row.oneoffSpend ? `，大額支出 ${money(row.oneoffSpend)}` : ''}`).join('；');
  return <div className="bars-wrap">
    <ul className="legend" aria-hidden="true"><li className="income">收入</li><li className="daily">日常支出</li><li className="oneoff">大額支出</li></ul>
    <div className="bars-scroll" ref={box}>
      <svg className="bars" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={label}>
        {[0, 1, 2, 3, 4].map(tick => <g key={tick}>
          <line x1={left} x2={width} y1={y(step * tick)} y2={y(step * tick)} className={tick ? 'grid' : 'axis'}/>
          <text x={left - 6} y={y(step * tick) + 4} textAnchor="end">{short(step * tick)}</text>
        </g>)}
        {months.map((row, index) => {
          const x = left + slot * index + (slot - bar * 2 - 3) / 2;
          return <g key={row.month}>
            <rect className="income" x={x} y={y(monthIncome(row))} width={bar} height={bottom - y(monthIncome(row))} rx="3"/>
            <rect className="daily" x={x + bar + 3} y={y(row.dailySpend)} width={bar} height={bottom - y(row.dailySpend)} rx="3"/>
            {row.oneoffSpend > 0 && <rect className="oneoff" x={x + bar + 3} y={y(row.dailySpend + row.oneoffSpend)} width={bar} height={y(row.dailySpend) - y(row.dailySpend + row.oneoffSpend)} rx="3"/>}
            <text x={left + slot * index + slot / 2} y={height - 6} textAnchor="middle">{narrow ? Number(row.month.slice(5)) : monthLabel(row.month)}</text>
          </g>;
        })}
      </svg>
    </div>
  </div>;
}

function MonthTable({ months }: { months: CashflowMonth[] }) {
  return <div className="table-scroll"><table className="trend-table">
    <thead><tr><th scope="col">月份</th><th scope="col">收入</th><th scope="col">日常支出</th><th scope="col">大額支出</th><th scope="col">結餘</th><th scope="col">投資淨投入</th></tr></thead>
    <tbody>{months.map(row => <tr key={row.month}><th scope="row">{row.month}</th><td>{money(monthIncome(row))}</td><td>{money(row.dailySpend)}</td>
      <td>{row.oneoffSpend ? money(row.oneoffSpend) : '—'}</td><td>{money(monthIncome(row) - row.dailySpend - row.oneoffSpend)}</td><td>{money(row.invested)}</td></tr>)}</tbody>
  </table></div>;
}
