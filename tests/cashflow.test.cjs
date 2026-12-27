const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=process.cwd();const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'cashflow-unit-'));
execFileSync(path.join(root,'node_modules/.bin/tsc'),['lib/cashflow.ts','--outDir',temporary,'--module','commonjs','--target','ES2022','--skipLibCheck','--ignoreConfig']);
const {summarizeCashflow,cashflowYears,emergencyMonths,applyCashSpend,isCashWithdrawal,withdrawalsToAsk}=require(path.join(temporary,'cashflow.js'));
test.after(()=>fs.rmSync(temporary,{recursive:true,force:true}));
const row=(month,fields={})=>({month,salary:60000,otherIncome:0,investIncome:0,onetimeIncome:0,dailySpend:30000,oneoffSpend:0,invested:0,complete:true,...fields});

test('averages use complete months only and keep one-off spending apart',()=>{
  const data={available:true,months:[row('2026-01',{complete:false,dailySpend:5000}),row('2026-02',{salary:120000,dailySpend:40000}),row('2026-03',{dailySpend:20000,oneoffSpend:90000,investIncome:3000}),row('2026-04',{complete:false})],
    oneoff:[{month:'2026-03',label:'家具家電',amount:90000},{month:'2026-04',label:'旅遊',amount:5000}]};
  const summary=summarizeCashflow(data);
  assert.equal(summary.from,'2026-02');assert.equal(summary.through,'2026-03');
  assert.deepEqual(summary.income,{average:91500,min:63000,max:120000});
  assert.deepEqual(summary.daily,{average:30000,min:20000,max:40000});
  assert.deepEqual(summary.surplus,{average:61500,min:43000,max:80000});
  assert.equal(summary.oneoffTotal,90000);
  assert.deepEqual(summary.oneoffGroups,[{label:'家具家電',amount:90000}]);
});

test('no complete month gives no summary; limit keeps the latest months',()=>{
  assert.equal(summarizeCashflow({available:true,months:[row('2026-01',{complete:false})],oneoff:[]}),undefined);
  const months=Array.from({length:15},(_,i)=>row(`2025-${String(i%12+1).padStart(2,'0')}`.replace(/^2025-(\d+)$/,(m,n)=>i<12?m:`2026-${n}`)));
  const summary=summarizeCashflow({available:true,months,oneoff:[]});
  assert.equal(summary.months.length,12);assert.equal(summary.through,'2026-03');
});

test('one-time income is kept out of the regular income average and grouped by kind',()=>{
  const data={available:true,months:[row('2026-01',{onetimeIncome:80000}),row('2026-02',{investIncome:2000}),row('2026-03',{complete:false,onetimeIncome:9000})],
    oneoff:[],incomeOneoff:[{month:'2026-01',label:'年終／獎金',amount:70000},{month:'2026-01',label:'稿費',amount:10000},{month:'2026-03',label:'稿費',amount:9000}]};
  const summary=summarizeCashflow(data);
  assert.deepEqual(summary.income,{average:61000,min:60000,max:62000});
  assert.equal(summary.onetimeIncome,80000);
  assert.deepEqual(summary.onetimeIncomeGroups,[{label:'年終／獎金',amount:70000},{label:'稿費',amount:10000}]);
  assert.deepEqual(summarizeCashflow({available:true,months:[row('2026-01')],oneoff:[]}).onetimeIncomeGroups,[]);
});

test('purchases and regular saving are totalled only when every month has them',()=>{
  const months=[row('2026-01',{invested:-50000,bought:60000,dca:40000}),row('2026-02',{invested:30000,bought:30000,dca:30000}),row('2026-03',{complete:false,bought:99999,dca:99999})];
  const summary=summarizeCashflow({available:true,months,oneoff:[]});
  assert.deepEqual([summary.investedTotal,summary.boughtTotal,summary.dcaTotal],[-20000,90000,70000]);
  const older=summarizeCashflow({available:true,months:[row('2026-01',{invested:1000})],oneoff:[]});
  assert.equal(older.boughtTotal,undefined);assert.equal(older.dcaTotal,undefined);
});

test('a year summarizes that calendar year only',()=>{
  const data={available:true,months:[row('2025-11',{dailySpend:10000}),row('2025-12',{dailySpend:20000}),row('2026-01'),row('2026-02',{complete:false})],
    oneoff:[{month:'2025-12',label:'旅遊',amount:8000},{month:'2026-01',label:'家具家電',amount:5000}]};
  assert.deepEqual(cashflowYears(data),['2026','2025']);
  const summary=summarizeCashflow(data,'2025');
  assert.equal(summary.from,'2025-11');assert.equal(summary.through,'2025-12');
  assert.equal(summary.daily.average,15000);
  assert.deepEqual(summary.oneoffGroups,[{label:'旅遊',amount:8000}]);
  assert.equal(summarizeCashflow(data,'2024'),undefined);
});

test('salary rate leaves out dividends and one-off items; actual rate counts everything and can go negative',()=>{
  const data={available:true,months:[row('2026-01',{investIncome:10000,onetimeIncome:20000,oneoffSpend:40000}),row('2026-02',{oneoffSpend:150000})],oneoff:[]};
  const summary=summarizeCashflow(data);
  assert.equal(summary.salarySavingRate,0.5);
  // Income 60000*2 + 10000 + 20000 = 150000; spending 30000*2 + 190000 = 250000.
  assert.equal(summary.actualSavingRate,-100000/150000);
  const none=summarizeCashflow({available:true,months:[row('2026-01',{salary:0})],oneoff:[]});
  assert.equal(none.salarySavingRate,undefined);assert.equal(none.actualSavingRate,undefined);
});

test('emergency fund counts months of average daily spending the bank cash covers',()=>{
  assert.equal(emergencyMonths({month:'2026-03',amount:180000},30000),6);
  assert.equal(emergencyMonths(undefined,30000),undefined);
  assert.equal(emergencyMonths({month:'2026-03',amount:180000},0),undefined);
});

test('daily spending groups add up within the period only',()=>{
  const data={available:true,months:[row('2026-01'),row('2026-02')],oneoff:[],
    dailyGroups:[{month:'2025-12',label:'餐飲',amount:9999},{month:'2026-01',label:'餐飲',amount:10000},{month:'2026-02',label:'餐飲',amount:8000},{month:'2026-02',label:'交通',amount:30000}]};
  assert.deepEqual(summarizeCashflow(data).dailyGroups,[{label:'交通',amount:30000},{label:'餐飲',amount:18000}]);
  assert.deepEqual(summarizeCashflow({available:true,months:[row('2026-01')],oneoff:[]}).dailyGroups,[]);
});

test('a cash purchase from withdrawn cash leaves total spending alone; one outside the bank adds to it',()=>{
  const data={available:true,months:[row('2026-05',{dailySpend:45000})],oneoff:[],dailyGroups:[{month:'2026-05',label:'現金與儲值',amount:32000},{month:'2026-05',label:'餐飲',amount:13000}]};
  const moved=summarizeCashflow(applyCashSpend(data,[{id:'a',month:'2026-05',label:'手機',amount:30000,fromBank:true}]));
  assert.deepEqual([moved.daily.average,moved.oneoffTotal],[15000,30000]);
  assert.deepEqual(moved.oneoffGroups,[{label:'手機',amount:30000}]);
  assert.deepEqual(moved.dailyGroups,[{label:'餐飲',amount:13000},{label:'現金與儲值',amount:2000}]);
  const added=summarizeCashflow(applyCashSpend(data,[{id:'b',month:'2026-05',label:'二手家具',amount:5000,fromBank:false}]));
  assert.deepEqual([added.daily.average,added.oneoffTotal],[45000,5000]);
  assert.equal(applyCashSpend(data,[]).months,data.months);
});

test('only large cash withdrawals are asked about, and recorded purchases cover the earliest ones',()=>{
  for (const text of ['現金提 ＡＴＭ','CD提款','跨行提款','ATM提款']) assert.equal(isCashWithdrawal(text),true,text);
  for (const text of ['跨行轉 行動網','轉帳提 街口','轉帳支取','CD轉出','行動跨轉','手機轉帳','媒體轉帳','轉支']) assert.equal(isCashWithdrawal(text),false,text);
  const rows=[{txnDate:'2026-12-18',description:'CD提款',amount:-10000},{txnDate:'2026-12-05',description:'現金提 ATM',amount:-20000},
    {txnDate:'2026-12-05',description:'現金提 ATM',amount:-20000},{txnDate:'2026-12-07',description:'現金提 ATM',amount:-3000},
    {txnDate:'2026-12-09',description:'跨行轉 行動網',amount:-50000},{txnDate:'2026-12-10',description:'CD提款',amount:-30000,currency:'USD'}];
  assert.deepEqual(withdrawalsToAsk(rows,0).ask.map(row=>[row.txnDate,row.amount]),[['2026-12-05',20000],['2026-12-05',20000],['2026-12-18',10000]]);
  const some=withdrawalsToAsk(rows,30000);
  assert.deepEqual([some.covered.length,some.ask.map(row=>row.txnDate)],[2,['2026-12-18']]);
});
