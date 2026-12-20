const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=process.cwd();const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ledger-unit-'));
process.env.LEDGER_DATA_DIR=path.join(temporary,'data');fs.mkdirSync(process.env.LEDGER_DATA_DIR);
execFileSync(path.join(root,'node_modules/.bin/tsc'),['lib/store.ts','lib/model.ts','lib/summary.ts','--outDir',path.join(temporary,'compiled'),'--module','commonjs','--target','ES2022','--skipLibCheck','--ignoreConfig','--types','node']);
const {mutate,read,present}=require(path.join(temporary,'compiled/store.js'));
const {summarize,checklist,isExpected,shiftMonth}=require(path.join(temporary,'compiled/summary.js'));
// A bill as an import would deliver it (title and amount already read from the statement).
function imported(){const data=read();data.drafts.push({id:'imported-'+data.drafts.length,title:'中華電信',month:'2026-11',due:'2026-11-24',amount:699,source:'paper'});write(data);}
const fixture=()=>({month:'2026-11',salary:68000,synced:false,entries:[],drafts:[],bills:[]});
function write(data=fixture()){fs.writeFileSync(path.join(process.env.LEDGER_DATA_DIR,'ledger.json'),JSON.stringify(data));}
function schedule(fields={}){mutate({action:'schedule',title:'電費',source:'paper',startMonth:'2026-11',endMonth:'',interval:2,dueDay:31,...fields});return read().schedules.at(-1);}
function confirmDraft(draft,fields={}){mutate({action:'confirm',id:draft.id,title:draft.title,month:draft.month,due:draft.due,amount:1200,source:draft.source,scheduleId:draft.scheduleId,...fields});}
test.after(()=>fs.rmSync(temporary,{recursive:true,force:true}));
test('unknown and confirmed zero stay distinct across persistence',()=>{write();let report=summarize(read(),'2026-11');assert.equal(report.investment,null);assert.equal(report.dividends,null);assert.equal(report.balance,null);assert.equal(report.hasBills,false);
mutate({action:'investment',month:'2026-11',amount:0,dividends:null});assert.equal(summarize(read(),'2026-11').investment,0);assert.equal(summarize(read(),'2026-11').balance,null);
mutate({action:'investment',month:'2026-11',amount:0,dividends:0});mutate({action:'complete_month',month:'2026-11',complete:true});assert.equal(summarize(read(),'2026-11').balance,68000);
mutate({action:'investment',month:'2026-11',amount:null,dividends:0});assert.equal(summarize(read(),'2026-11').balance,null);});
test('recurrence anchors, annual boundaries, and short months',()=>{write();const recurring=schedule();assert.equal(isExpected(recurring,'2026-10'),false);assert.equal(isExpected(recurring,'2026-11'),true);assert.equal(isExpected(recurring,'2026-12'),false);assert.equal(isExpected(recurring,'2027-01'),true);
const yearly=schedule({title:'保費',interval:12,startMonth:'2026-02',endMonth:'2028-02'});assert.equal(isExpected(yearly,'2027-02'),true);assert.equal(isExpected(yearly,'2027-03'),false);assert.equal(isExpected(yearly,'2029-02'),false);
mutate({action:'schedule_draft',id:yearly.id,month:'2027-02'});assert.equal(read().drafts[0].due,'2027-02-28');assert.equal(shiftMonth('2026-01',-1),'2025-12');});
test('missing and draft bills block completion; duplicate confirmation rejected',()=>{write();const recurring=schedule({interval:1});assert.throws(()=>mutate({action:'complete_month',month:'2026-11',complete:true}));
mutate({action:'schedule_draft',id:recurring.id,month:'2026-11'});assert.throws(()=>mutate({action:'schedule_draft',id:recurring.id,month:'2026-11'}));assert.throws(()=>mutate({action:'complete_month',month:'2026-11',complete:true}));const draft=read().drafts[0];confirmDraft(draft);assert.equal(checklist(read(),'2026-11')[0].bill.amount,1200);assert.throws(()=>confirmDraft(draft));mutate({action:'complete_month',month:'2026-11',complete:true});assert.equal(summarize(read(),'2026-11').billsComplete,true);});
test('edit, pay, undo, void, restore preserve source and avoid double expense',()=>{write();imported();const draft=read().drafts[0];confirmDraft(draft);const common={id:draft.id,title:'電信修正',source:'paper',month:'2026-11',due:'2026-11-20',amount:1300,autoDebit:true};
mutate({action:'complete_month',month:'2026-11',complete:true});mutate({action:'edit_bill',...common});assert.equal(summarize(read(),'2026-11').billsComplete,false);assert.equal(read().bills[0].original.amount,699);
mutate({action:'pay',id:draft.id,date:'2026-11-01'});assert.equal(summarize(read(),'2026-11').expenses,1300);mutate({action:'unpay',id:draft.id});assert.equal(read().bills[0].paidOn,undefined);assert.equal(summarize(read(),'2026-11').expenses,1300);
mutate({action:'void_bill',id:draft.id});assert.equal(summarize(read(),'2026-11').expenses,0);mutate({action:'restore_bill',id:draft.id});assert.equal(summarize(read(),'2026-11').expenses,1300);
mutate({action:'edit_bill',...common,month:'2026-12'});assert.equal(summarize(read(),'2026-11').expenses,0);assert.equal(summarize(read(),'2026-12').expenses,1300);assert.equal(read().bills[0].original.amount,699);});
test('card-covered bills do not duplicate card totals',()=>{write();imported();confirmDraft(read().drafts[0],{coveredByCard:true,amount:699});const id=read().bills[0].id;assert.equal(summarize(read(),'2026-11').expenses,0);assert.throws(()=>mutate({action:'pay',id,date:'2026-11-01'}));
const data=read();data.drafts.push({id:'card',title:'卡費',month:'2026-11',due:'2026-11-25',amount:2000,source:'card'});write(data);confirmDraft(read().drafts[0],{amount:2000});assert.equal(summarize(read(),'2026-11').expenses,2000);});
test('investment replaces monthly amounts; salary is estimated until dated',()=>{write();mutate({action:'investment',month:'2026-11',amount:10000,dividends:1000});mutate({action:'investment',month:'2026-11',amount:12000,dividends:2000});assert.equal(summarize(read(),'2026-11').income,70000);assert.equal(summarize(read(),'2026-11').investment,12000);assert.equal(summarize(read(),'2026-11').salaryReceived,false);
mutate({action:'salary',month:'2026-11',amount:68000,receivedOn:'2026-11-01'});assert.equal(summarize(read(),'2026-11').salaryReceived,true);mutate({action:'salary',month:'2026-11',amount:68000,receivedOn:''});assert.equal(summarize(read(),'2026-11').salaryReceived,false);
for(const amount of [-1,1.1,'0',1000000000])assert.throws(()=>mutate({action:'investment',month:'2026-11',amount,dividends:0}));});
test('legacy data and explicit zero survive upgrade with backup',()=>{const old=fixture();old.entries=[{id:'salary',date:'2026-11-30',amount:68000,kind:'income',label:'預設'},{id:'old-expense',date:'2026-11-01',amount:999999,kind:'expense',label:'legacy'}];old.investments={'2026-11':{amount:0,dividends:0}};write(old);assert.equal(present(read()).totals['2026-11'].expenses,0);assert.equal(summarize(read(),'2026-11').investment,0);assert.equal(summarize(read(),'2026-11').salaryReceived,false);mutate({action:'complete_month',month:'2026-11',complete:true});assert.ok(fs.existsSync(path.join(process.env.LEDGER_DATA_DIR,'ledger.json.before-v020')));assert.equal(read().entries.length,2);});
test('partial manual drafts stay outside expenses, explicit zero survives, deletion releases completion',()=>{
  write();mutate({action:'manual_draft',month:'2026-11'});
  const draft=read().drafts[0];
  assert.equal(draft.amountUnfilled,true);
  const fields={id:draft.id,title:'其他帳單',month:'2026-11',due:'',amount:null,source:'paper'};
  mutate({action:'save_draft',...fields});
  assert.equal(read().drafts[0].title,'其他帳單');
  assert.equal(read().drafts[0].amountUnfilled,true);
  assert.equal(summarize(read(),'2026-11').expenses,0);
  assert.throws(()=>mutate({action:'confirm',...fields}));
  assert.throws(()=>mutate({action:'save_draft',...fields,amount:-1}));
  assert.throws(()=>mutate({action:'complete_month',month:'2026-11',complete:true}));
  mutate({action:'save_draft',...fields,amount:0,due:'2026-11-20'});
  assert.equal(read().drafts[0].amountUnfilled,false);
  mutate({action:'delete_draft',id:draft.id});
  assert.equal(read().drafts.length,0);
  mutate({action:'complete_month',month:'2026-11',complete:true});
  assert.equal(summarize(read(),'2026-11').billsComplete,true);
  assert.throws(()=>mutate({action:'delete_draft',id:draft.id}));
});
test('salary and investment save together or not at all',()=>{write();
assert.throws(()=>mutate({action:'month_income',month:'2026-11',salary:70000,receivedOn:'',amount:-1,dividends:0}),/金額請填非負整數/);
assert.equal(summarize(read(),'2026-11').salary,68000);
mutate({action:'month_income',month:'2026-11',salary:70000,receivedOn:'2026-11-01',amount:5000,dividends:null});
const report=summarize(read(),'2026-11');assert.equal(report.salary,70000);assert.equal(report.salaryReceived,true);assert.equal(report.investment,5000);assert.equal(report.dividends,null);});
test('a new ledger is empty and a bill photo starts a blank draft',()=>{
  fs.rmSync(path.join(process.env.LEDGER_DATA_DIR,'ledger.json'),{force:true});
  const fresh=read();assert.deepEqual([fresh.bills,fresh.drafts,fresh.schedules,fresh.entries],[[],[],[],[]]);assert.equal(fresh.salary,0);
  write();const id='0f8fad5b-d9cb-469f-a165-70867728950e';
  assert.throws(()=>mutate({action:'photo_draft',month:'2026-11',attachmentId:id}),/照片不存在/);
  fs.mkdirSync(path.join(process.env.LEDGER_DATA_DIR,'attachments'),{recursive:true});
  fs.writeFileSync(path.join(process.env.LEDGER_DATA_DIR,'attachments',id+'.json'),'{}');
  mutate({action:'photo_draft',month:'2026-11',attachmentId:id});
  const draft=read().drafts[0];
  assert.equal(draft.attachmentId,id);assert.equal(draft.title,'');assert.equal(draft.amountUnfilled,true);assert.equal(draft.manual,true);
  mutate({action:'photo_draft',month:'2026-11',attachmentId:id,title:' 電費 ',amount:880,due:'2026-12-02'});
  const read2=read().drafts[1];
  assert.deepEqual([read2.title,read2.amount,read2.due,read2.amountUnfilled],['電費',880,'2026-12-02',false]);
  mutate({action:'photo_draft',month:'2026-11',attachmentId:id,title:'',amount:-1,due:'2026-02-30'});
  const read3=read().drafts[2];
  assert.deepEqual([read3.title,read3.amount,read3.due,read3.amountUnfilled],['',0,'',true]);
  const photo=path.join(process.env.LEDGER_DATA_DIR,'attachments',id+'.json');
  mutate({action:'delete_draft',id:read().drafts[0].id});mutate({action:'delete_draft',id:read().drafts[0].id});
  assert.ok(fs.existsSync(photo),'a photo another draft still uses stays');
  mutate({action:'confirm',id:read().drafts[0].id,title:'電費',month:'2026-11',due:'2026-12-02',amount:880,source:'paper'});assert.equal(read().bills[0].attachmentId,id);
  mutate({action:'photo_draft',month:'2026-11',attachmentId:id});mutate({action:'delete_draft',id:read().drafts.at(-1).id});
  assert.ok(fs.existsSync(photo),'a confirmed bill keeps its photo');
  const other='1f8fad5b-d9cb-469f-a165-70867728950e',otherPhoto=path.join(process.env.LEDGER_DATA_DIR,'attachments',other);
  fs.writeFileSync(otherPhoto+'.json','{}');fs.writeFileSync(otherPhoto,'x');
  mutate({action:'photo_draft',month:'2026-11',attachmentId:other});mutate({action:'delete_draft',id:read().drafts.at(-1).id});
  assert.equal(fs.existsSync(otherPhoto)||fs.existsSync(otherPhoto+'.json'),false,'a deleted draft takes its photo with it');
  assert.throws(()=>mutate({action:'sync'}),/無法識別/);assert.throws(()=>mutate({action:'paper',title:'中華電信',month:'2026-11'}),/無法識別/);
});

test('auto-debit bills settle on the matched debit or once their date passes; zero bills need no payment',()=>{
  const {needsPayment,autoSettleCandidates}=require(path.join(temporary,'compiled/summary.js'));
  const bill=(id,fields)=>({id,title:id,month:'2026-11',due:'2026-11-20',amount:1000,source:'card',...fields});
  write({...fixture(),bills:[bill('past',{autoDebit:true,due:'2000-01-05'}),bill('future',{autoDebit:true,due:'2999-01-05'}),bill('matched',{autoDebit:true,due:'2999-01-05'}),
    bill('manual',{due:'2000-01-05'}),bill('zero',{autoDebit:true,amount:0,due:'2999-01-05'})]});
  assert.equal(needsPayment(read().bills.find(item=>item.id==='zero')),false);
  assert.deepEqual(autoSettleCandidates(read(),'2026-12-14').map(item=>item.id),['past']);
  mutate({action:'auto_settle',matches:{matched:'2000-01-03',future:'2999-01-01',past:'not a date'}});
  const byId=Object.fromEntries(read().bills.map(item=>[item.id,item]));
  assert.equal(byId.past.paidOn,'2000-01-05');assert.equal(byId.matched.paidOn,'2000-01-03');
  assert.equal(byId.future.paidOn,undefined);assert.equal(byId.manual.paidOn,undefined);assert.equal(byId.zero.paidOn,undefined);
  // Undoing an automatic payment means the debit failed: the bill is no longer treated as automatic.
  mutate({action:'unpay',id:'past'});mutate({action:'auto_settle'});
  assert.equal(read().bills.find(item=>item.id==='past').paidOn,undefined);assert.equal(read().bills.find(item=>item.id==='past').autoDebit,false);
});

test('a card statement creates its bill, updates it while unpaid and leaves a paid one alone',()=>{
  write();
  mutate({action:'statement_bill',title:'甲信用卡',month:'2026-11',due:'2999-12-10',amount:1500});
  assert.deepEqual(read().bills.map(item=>[item.title,item.amount,item.autoDebit,item.source]),[['甲信用卡',1500,true,'card']]);
  mutate({action:'statement_bill',title:'甲信用卡',month:'2026-11',due:'2999-12-11',amount:1600});
  assert.deepEqual(read().bills.map(item=>[item.amount,item.due]),[[1600,'2999-12-11']]);
  const data=read();data.bills[0].paidOn='2026-11-30';write(data);
  mutate({action:'statement_bill',title:'甲信用卡',month:'2026-11',due:'2999-12-11',amount:9});
  assert.equal(read().bills[0].amount,1600);
  assert.throws(()=>mutate({action:'statement_bill',title:'',month:'2026-11',due:'2999-12-11',amount:1}),/不完整/);
});

test('bill breakdown ranks cards and household bills and compares a household bill with its last period',()=>{
  const {billBreakdown}=require(path.join(temporary,'compiled/summary.js'));
  const bill=(id,fields)=>({id,title:id,month:'2026-11',due:'2026-11-20',amount:1000,source:'paper',...fields});
  const data={...fixture(),bills:[
    bill('甲信用卡',{source:'card',amount:5000}),bill('乙信用卡',{source:'card',amount:12000}),bill('丙信用卡',{source:'card',amount:0}),
    bill('電費',{amount:2600,scheduleId:'power'}),bill('old-power',{title:'電費（舊名）',month:'2026-09',amount:1800,scheduleId:'power'}),
    bill('水費',{amount:400}),bill('水費-上期',{title:'水費',month:'2026-09',amount:420}),
    bill('電信',{amount:699,coveredByCard:true}),bill('作廢',{source:'card',amount:9999,voidedOn:'2026-11-02'}),
    bill('下個月',{source:'card',month:'2026-12',amount:7000})]};
  const result=billBreakdown(data,'2026-11');
  assert.deepEqual(result.cards.map(item=>[item.label,item.amount]),[['乙',12000],['甲',5000],['丙',0]]);
  assert.deepEqual(result.household.map(item=>[item.label,item.amount,item.previous]),[['電費',2600,1800],['水費',400,420]]);
  assert.deepEqual([result.cardTotal,result.householdTotal,result.total],[17000,3000,20000]);
});

test('a photographed bill is filed under the fixed bill it names, once per period',()=>{
  write();const id='2f8fad5b-d9cb-469f-a165-70867728950e';
  fs.mkdirSync(path.join(process.env.LEDGER_DATA_DIR,'attachments'),{recursive:true});
  fs.writeFileSync(path.join(process.env.LEDGER_DATA_DIR,'attachments',id+'.json'),'{}');
  for (const [title,startMonth] of [['電費','2026-11'],['水費','2026-11'],['瓦斯費','2026-10']])
    mutate({action:'schedule',title,source:'paper',startMonth,interval:2,dueDay:20,autoDebit:false,coveredByCard:false});
  const schedules=read().schedules;const idOf=title=>schedules.find(item=>item.title===title).id;
  const photo=(title,month='2026-11')=>{mutate({action:'photo_draft',month,attachmentId:id,title,amount:900});return read().drafts.at(-1);};
  let draft=photo('台電電費');assert.deepEqual([draft.title,draft.scheduleId],['電費',idOf('電費')]);
  draft=photo('台灣自來水');assert.deepEqual([draft.title,draft.scheduleId],['水費',idOf('水費')]);
  draft=photo('台電電費');assert.deepEqual([draft.title,draft.scheduleId],['台電電費',undefined],'the period already has its 電費');
  draft=photo('欣欣天然氣');assert.equal(draft.scheduleId,undefined,'瓦斯 is not due in November');
  draft=photo('欣欣天然氣','2026-12');assert.deepEqual([draft.title,draft.scheduleId],['瓦斯費',idOf('瓦斯費')]);
  draft=photo('中華電信');assert.equal(draft.scheduleId,undefined);
  mutate({action:'confirm',id:read().drafts[0].id,title:'電費',month:'2026-11',due:'2026-11-20',amount:900,source:'paper',scheduleId:idOf('電費')});
  assert.ok(checklist(read(),'2026-11').find(item=>item.title==='電費').bill);
});

test('the same bill saved twice is caught; another month, amount or a removed copy is fine',()=>{
  write();
  const add=(fields)=>{mutate({action:'manual_draft',month:'2026-10'});const draft=read().drafts.at(-1);
    return ()=>mutate({action:'confirm',id:draft.id,month:'2026-10',due:'2026-10-25',source:'paper',...fields});};
  add({title:'臺北自來水',amount:220})();
  assert.throws(add({title:'台北 自來水',amount:220}),/已經有一張「臺北自來水」220 元的帳單/);
  add({title:'臺北自來水',amount:230})();
  const kept=read().bills[0].id;mutate({action:'void_bill',id:kept});
  add({title:'臺北自來水',amount:220})();
  assert.equal(read().bills.filter(bill=>!bill.voidedOn).length,2);
  const bill=read().bills.find(item=>!item.voidedOn&&item.amount===230);
  assert.throws(()=>mutate({action:'edit_bill',id:bill.id,title:'臺北自來水',month:'2026-10',due:'2026-10-25',amount:220,source:'paper'}),/重複/);
});
test('only a removed bill can be deleted for good, and its photo goes with it',()=>{write();imported();const draft=read().drafts[0];confirmDraft(draft);
const {orphanedAttachment}=require(path.join(temporary,'compiled/store.js'));
assert.throws(()=>mutate({action:'delete_bill',id:draft.id}),/只有已移除/);
mutate({action:'void_bill',id:draft.id});const before=read();before.bills[0].attachmentId='00000000-0000-0000-0000-000000000001';write(before);
const after=mutate({action:'delete_bill',id:draft.id});assert.equal(after.bills.length,0);
assert.equal(orphanedAttachment(before,{action:'delete_bill',id:draft.id},after),'00000000-0000-0000-0000-000000000001');});
