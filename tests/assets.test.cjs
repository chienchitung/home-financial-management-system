const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=process.cwd();const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'assets-unit-'));
execFileSync(path.join(root,'node_modules/.bin/tsc'),['lib/assets.ts','--outDir',temporary,'--module','commonjs','--target','ES2022','--skipLibCheck','--ignoreConfig']);
const {summarizeAssets}=require(path.join(temporary,'assets.js'));
test.after(()=>fs.rmSync(temporary,{recursive:true,force:true}));
// Fictional balances.
const row=(month,institution,label,amountTwd,asOf,fields={})=>({month,kind:'bank',institution,label,currency:'TWD',amount:amountTwd,amountTwd,asOf,...fields});
const data={available:true,rates:[{currency:'TWD',rate:1,asOf:'2026-03-10'},{currency:'USD',rate:30,asOf:'2026-03-10'}],rows:[
  row('2026-01','甲銀行','台幣存款',100000,'2026-01-31'),row('2026-01','乙證券','台股',500000,'2026-01-31',{kind:'securities'}),
  row('2026-02','甲銀行','台幣存款',120000,'2026-02-27'),row('2026-02','乙證券','台股',540000,'2026-02-28',{kind:'securities'}),
  row('2026-02','丙銀行','外幣存款（USD）',30000,'2026-01-15',{currency:'USD',amount:1000}),row('2026-02','丁銀行','台幣存款',0,'2026-02-20')]};

test('totals each month, compares with earlier months and flags old statements',()=>{
  const summary=summarizeAssets(data);
  assert.equal(summary.month,'2026-02');
  assert.deepEqual(summary.latest,{month:'2026-02',bank:150000,securities:540000,other:0,total:690000});
  assert.equal(summary.monthChange,90000);assert.deepEqual(summary.sinceStart,{from:'2026-01',change:90000});
  assert.deepEqual(summary.institutions.map(group=>[group.institution,group.total]),[['乙證券',540000],['甲銀行',120000],['丙銀行',30000]]);
  assert.deepEqual(summary.stale.map(item=>item.institution),['丙銀行']);
  assert.deepEqual(summary.foreign.map(rate=>rate.currency),['USD']);
});

test('an earlier month can be picked; no rows gives no summary',()=>{
  const summary=summarizeAssets(data,'2026-01');
  assert.equal(summary.latest.total,600000);assert.equal(summary.monthChange,undefined);
  assert.equal(summarizeAssets({available:false,rows:[],rates:[]}),undefined);
});

test('holdings use each broker\'s last statement, convert foreign ones and show regular purchases',()=>{
  const {summarizeHoldings}=require(path.join(temporary,'assets.js'));
  // Fictional holdings.
  const h=(month,symbol,name,shares,value,fields={})=>({month,asOf:month+'-28',broker:'乙證券',market:'TW',symbol,name,currency:'TWD',shares,cost:value/2,value,gain:value/2,dividends:100,...fields});
  const withHoldings={...data,holdings:[
    h('2026-01','0099','測試ETF',1000,50000),h('2026-01','9999','測試個股',100,40000),
    h('2026-02','0099','測試ETF',1100,60000),h('2026-02','9999','測試個股',100,30000,{gain:-5000,cost:35000}),
    h('2026-01','ZZZ','Fake Corp',2,100,{market:'US',currency:'USD',dividends:null,cost:80,gain:20})]};
  const summary=summarizeHoldings(withHoldings,'2026-02');
  assert.deepEqual(summary.items.map(item=>[item.symbol,item.kind,item.valueTwd,item.added]),[['0099','etf',60000,100],['9999','stock',30000,undefined],['ZZZ','foreign',3000,undefined]]);
  assert.equal(summary.total,93000);assert.equal(summary.gain,30000-5000+600);
  assert.deepEqual(summary.groups.map(group=>group.label),['個股','ETF','海外股票']);
  assert.equal(summarizeHoldings(withHoldings,'2026-01').items.length,3);
  assert.equal(summarizeHoldings(data,'2026-02'),undefined);
});

test('holdings without a cost show no gain instead of zero',()=>{
  const {summarizeHoldings}=require(path.join(temporary,'assets.js'));
  const summary=summarizeHoldings({...data,holdings:[{month:'2026-02',asOf:'2026-02-20',broker:'丁證券',market:'TW',symbol:'0096',name:'測試ETF',currency:'TWD',shares:10,cost:null,value:1000,gain:null,dividends:null}]},'2026-02');
  assert.equal(summary.items[0].gainTwd,null);assert.equal(summary.gain,0);assert.equal(summary.gainUnknown,true);
});

test('dividends counted from a date are labelled, per holding and in the total',()=>{
  const {summarizeHoldings,sinceLabel}=require(path.join(temporary,'assets.js'));
  const row=(symbol,broker,fields)=>({month:'2026-02',asOf:'2026-02-20',broker,market:'TW',symbol,name:symbol,currency:'TWD',shares:10,cost:500,value:1000,gain:500,dividends:300,...fields});
  const summary=summarizeHoldings({...data,holdings:[row('0095','丁證券',{dividendsSince:'2026-01-01'}),row('0094','丁證券',{dividendsSince:'2026-01-01'}),row('0093','戊證券',{})]},'2026-02');
  assert.equal(summary.dividends,900);assert.deepEqual(summary.partialDividends,['丁證券 2026 年至今']);
  assert.equal(summary.items.find(item=>item.symbol==='0093').dividendsSince,undefined);
  assert.equal(sinceLabel('2026-03-05'),'2026/3/5 起');
});
