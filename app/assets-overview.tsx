import { useEffect, useState } from 'react';
import { summarizeAssets, summarizeHoldings, sinceLabel, type AssetData, type AssetMonth, type AssetRow, type HoldingSummary } from '../lib/assets';
import { money } from '../lib/summary';
import { Icon } from './icons';

const monthLabel = (value: string) => `${Number(value.slice(5))} 月`;
const fullMonth = (value: string) => `${value.slice(0, 4)} 年 ${monthLabel(value)}`;
const short = (value: number) => Math.abs(value) >= 10000 ? `${(value / 10000).toFixed(Math.abs(value) >= 1000000 ? 0 : 1)} 萬` : new Intl.NumberFormat('zh-TW').format(value);
const percent = (value: number) => `${Math.round(value * 100)}%`;
const signed = (value: number) => (value > 0 ? '+' : value < 0 ? '−' : '') + money(Math.abs(value));
const foreign = (row: AssetRow) => `${row.currency} ${new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 }).format(row.amount)}`;
const day = (value: string) => `${Number(value.slice(5, 7))}/${Number(value.slice(8))}`;

export function AssetsOverview() {
  const [data, setData] = useState<AssetData>();
  const [failed, setFailed] = useState('');
  const [month, setMonth] = useState<string>();
  useEffect(() => {
    fetch('/api/assets').then(async response => {
      if (response.status === 401) { window.location.href = '/login'; return; }
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error);
      setData(result);
    }).catch(cause => setFailed((cause instanceof Error && cause.message) || '讀取資產資料失敗，請稍後再試。'));
  }, []);

  if (failed) return <section className="panel" role="alert"><p>{failed}</p></section>;
  if (!data) return <p className="loading" role="status">載入資產資料中…</p>;
  const summary = data.available ? summarizeAssets(data, month) : undefined;
  if (!summary) return <section className="panel overview-empty" aria-label="資產">
    <span className="icon-tile large"><Icon name="wallet"/></span>
    <div><h2>還沒有餘額資料</h2><p>匯入銀行對帳單與證券對帳單後，這裡會顯示各帳戶餘額與總資產。</p></div>
  </section>;
  const { latest } = summary;
  const holdings = summarizeHoldings(data, latest.month);
  const isLast = latest.month === summary.months[summary.months.length - 1].month;
  const parts = [
    { key: 'bank', label: '存款', value: latest.bank },
    { key: 'securities', label: '證券', value: latest.securities },
    { key: 'other', label: '其他', value: latest.other },
  ].filter(part => part.value > 0);

  return <>
    <section className="panel asset-summary" aria-label="總資產">
      <div className="summary-head">
        <div><h2>總資產</h2><small>{fullMonth(latest.month)}底，依各帳戶最後一期對帳單</small></div>
        {!isLast && <button type="button" className="text-button" onClick={() => setMonth(undefined)}>回到最新月份</button>}
      </div>
      <strong className="asset-total">{money(latest.total)}</strong>
      <div className="asset-changes">
        {summary.monthChange !== undefined && <span className={'change ' + (summary.monthChange >= 0 ? 'up' : 'down')}>較上月 {signed(summary.monthChange)}</span>}
        {summary.sinceStart && <span className={'change ' + (summary.sinceStart.change >= 0 ? 'up' : 'down')}>較 {fullMonth(summary.sinceStart.from)} {signed(summary.sinceStart.change)}</span>}
      </div>
      <div className="composition" aria-hidden="true">{parts.map(part =>
        <span key={part.key} className={part.key} style={{ width: percent(part.value / latest.total) }}/>)}</div>
      <dl className="composition-legend">{parts.map(part =>
        <div key={part.key} className={part.key}><dt>{part.label}</dt><dd>{money(part.value)}<small>{percent(part.value / latest.total)}</small></dd></div>)}</dl>
    </section>
    {/* Where the money is comes first: it is what is looked up most. */}
    <section className="panel asset-list-panel" aria-labelledby="asset-list-title">
      <div className="section-title"><h2 id="asset-list-title">各機構餘額</h2><small>{fullMonth(latest.month)}底</small></div>
      <ul className="institution-list">{summary.institutions.map(group => <li key={group.institution} className={group.accounts.every(row => row.kind === 'securities') ? 'securities' : 'bank'}>
        <div className="institution-head">
          <span className="icon-tile"><Icon name={group.accounts.every(row => row.kind === 'securities') ? 'report' : 'bank'}/></span>
          <b>{group.institution}{holdings?.brokers.includes(group.institution) &&
            <a className="holdings-link" href="#holdings-title">看持股</a>}</b><strong>{money(group.total)}</strong>
        </div>
        <span className="share" aria-hidden="true"><span style={{ width: percent(group.total / latest.total) }}/></span>
        <ul className="account-list">{group.accounts.map(row => {
          const stale = summary.stale.includes(row);
          return <li key={row.label + row.currency}>
            <span>{row.label}{row.currency !== 'TWD' && <small>{foreign(row)}</small>}</span>
            <span className={'as-of' + (stale ? ' stale' : '')}>{stale ? `資料只到 ${day(row.asOf)}` : `${day(row.asOf)} 餘額`}</span>
            <b>{money(row.amountTwd)}</b>
          </li>;
        })}</ul>
      </li>)}</ul>
      <div className="asset-notes">
        {summary.foreign.length > 0 && <p>外幣依 {summary.foreign.map(rate => `${rate.currency} ${rate.rate}`).join('、')}（{summary.foreign[0].asOf}）換算成台幣，過去月份也用同一匯率。</p>}
        {summary.stale.length > 0 && <p>標示「資料只到」的帳戶還沒有這個月的對帳單，先沿用最後一期的餘額。</p>}
      </div>
    </section>
    <section className="panel" aria-labelledby="asset-trend-title">
      <div className="section-title wrap"><div><h2 id="asset-trend-title">每月底資產</h2>
        <small>點選月份可查看當時各帳戶餘額。</small></div></div>
      <AssetBars months={summary.months} active={latest.month} onSelect={setMonth}/>
    </section>
    {holdings && <Holdings summary={holdings}/>}
  </>;
}

const shares = (value: number) => new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 4 }).format(value);
const gainRate = (gain: number, cost: number) => cost > 0 ? ` (${gain >= 0 ? '+' : '−'}${Math.round(Math.abs(gain) / cost * 100)}%)` : '';

function Holdings({ summary }: { summary: HoldingSummary }) {
  const several = summary.brokers.length > 1;
  return <section className="panel holdings-panel" aria-labelledby="holdings-title">
    <div className="section-title wrap"><div><h2 id="holdings-title">持股明細</h2>
      <small>{summary.brokers.join('、')}，最新資料 {day(summary.asOf)}；股數的「+」是比上一期多買的。</small></div></div>
    <div className="holding-figures">
      <div><span>市值</span><strong>{money(summary.total)}</strong></div>
      <div><span>未實現損益{summary.gainUnknown && '（不含沒有成本的標的）'}</span><strong className={summary.gain >= 0 ? 'up' : 'down'}>{signed(summary.gain)}</strong></div>
      <div><span>累計股利{summary.partialDividends.length > 0 && `（${summary.partialDividends.join('、')}）`}</span><strong>{money(summary.dividends)}</strong></div>
    </div>
    <div className="composition holding-mix" aria-hidden="true">{summary.groups.map(group =>
      <span key={group.kind} className={group.kind} style={{ width: percent(group.share) }}/>)}</div>
    <dl className="composition-legend holding-legend">{summary.groups.map(group =>
      <div key={group.kind} className={group.kind}><dt>{group.label}</dt><dd>{money(group.value)}<small>{percent(group.share)}</small></dd></div>)}</dl>
    <table className="holding-table">
      <thead><tr><th scope="col">標的</th><th scope="col">股數</th><th scope="col">市值</th><th scope="col">占比</th><th scope="col">未實現損益</th><th scope="col">累計股利</th></tr></thead>
      <tbody>{summary.items.map(item => <tr key={item.broker + item.market + item.symbol} className={item.kind}>
        <th scope="row"><span className="holding-name"><i aria-hidden="true"/>{item.name}</span>
          <small>{item.symbol}{several ? ` · ${item.broker}` : ''}</small></th>
        <td data-label="股數">{shares(item.shares)}{item.added ? <small className="added">{item.added > 0 ? '+' : '−'}{shares(Math.abs(item.added))}</small> : null}</td>
        <td data-label="市值">{money(item.valueTwd)}{item.currency !== 'TWD' && <small>{item.currency} {new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 }).format(item.value)}</small>}</td>
        <td data-label="占比">{percent(item.share)}</td>
        {item.gainTwd === null || item.costTwd === null
          ? <td data-label="未實現損益" title="對帳單沒有提供成本">—</td>
          : <td data-label="未實現損益" className={item.gainTwd >= 0 ? 'up' : 'down'}>{signed(item.gainTwd)}<small>{gainRate(item.gainTwd, item.costTwd).trim()}</small></td>}
        <td data-label="累計股利">{item.dividendsTwd === null ? '—' : money(item.dividendsTwd)}{item.dividendsTwd !== null && item.dividendsSince && <small>{sinceLabel(item.dividendsSince)}</small>}</td>
      </tr>)}</tbody>
    </table>
  </section>;
}

function AssetBars({ months, active, onSelect }: { months: AssetMonth[]; active: string; onSelect: (month: string) => void }) {
  const max = Math.max(1, ...months.map(row => row.total));
  const magnitude = 10 ** Math.floor(Math.log10(max / 4));
  const step = Math.ceil(max / 4 / magnitude) * magnitude;
  const ceiling = step * 4;
  const height = (value: number) => `${(value / ceiling) * 100}%`;
  return <div className="asset-chart">
    <ul className="legend" aria-hidden="true"><li className="bank">存款</li><li className="securities">證券</li></ul>
    <div className="asset-plot">
      <div className="asset-grid" aria-hidden="true">{[4, 3, 2, 1, 0].map(tick =>
        <span key={tick} style={{ bottom: height(step * tick) }}><i>{short(step * tick)}</i></span>)}</div>
      <div className="asset-columns" role="group" aria-label="每月底資產，點選月份查看明細">{months.map((row, index) =>
        <button key={row.month} type="button" className={'asset-column' + (row.month === active ? ' active' : '') + (index >= months.length / 2 ? ' flip' : '')}
          aria-pressed={row.month === active}
          aria-label={`${fullMonth(row.month)}底：總資產 ${money(row.total)}，存款 ${money(row.bank)}，證券 ${money(row.securities)}`}
          onClick={() => onSelect(row.month)}>
          <span className="stack" style={{ height: height(row.total) }}>
            {row.securities > 0 && <span className="securities" style={{ flexGrow: row.securities }}/>}
            {row.bank > 0 && <span className="bank" style={{ flexGrow: row.bank }}/>}
            {row.other > 0 && <span className="other" style={{ flexGrow: row.other }}/>}
          </span>
          <span className="asset-tip" aria-hidden="true"><b>{fullMonth(row.month)}底</b>
            <span className="bank">存款 {money(row.bank)}</span><span className="securities">證券 {money(row.securities)}</span>
            <span className="total">合計 {money(row.total)}</span></span>
          <span className="asset-month">{monthLabel(row.month)}</span>
        </button>)}</div>
    </div>
  </div>;
}
