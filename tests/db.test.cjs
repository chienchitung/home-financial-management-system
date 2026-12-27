// Postgres storage tests. Run with TEST_DATABASE_URL pointing at a disposable database (local Postgres or a Neon branch);
// each run works inside its own schema and drops it afterwards. Skipped when TEST_DATABASE_URL is unset.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const base=process.env.TEST_DATABASE_URL;
const skip=!base&&'TEST_DATABASE_URL 未設定';
const root=process.cwd();
// Compile inside node_modules so the output can resolve the `pg` package.
const compiled=fs.mkdtempSync(path.join(root,'node_modules','.ledger-db-test-'));
const schema='ledger_test_'+process.pid+'_'+Date.now();
const withSchema=url=>{const parsed=new URL(url);parsed.searchParams.set('options','-c search_path='+schema);return parsed.toString();};
let pg,repo,store;
test.before(async()=>{
  if(skip)return;
  execFileSync(path.join(root,'node_modules/.bin/tsc'),['lib/repository.ts','lib/imports.ts','--outDir',compiled,'--module','commonjs','--target','ES2022','--skipLibCheck','--ignoreConfig','--types','node','--esModuleInterop']);
  pg=require('pg');
  const admin=new pg.Client({connectionString:base});await admin.connect();await admin.query(`CREATE SCHEMA ${schema}`);await admin.end();
  Object.assign(process.env,{DATABASE_URL:withSchema(base),LEDGER_ID:'unit',LEDGER_DEFAULT_SALARY:'50000'});delete process.env.LEDGER_ALLOW_RESET;delete process.env.VERCEL;
  repo=require(path.join(compiled,'repository.js'));store=require(path.join(compiled,'store.js'));
});
test.after(async()=>{
  fs.rmSync(compiled,{recursive:true,force:true});
  if(skip)return;
  const shared=globalThis.ledgerPool;if(shared)await shared.end();
  const admin=new pg.Client({connectionString:base});await admin.connect();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();
});
async function query(sql,params){const client=new pg.Client({connectionString:withSchema(base)});await client.connect();try{return (await client.query(sql,params)).rows;}finally{await client.end();}}

test('storage mode follows DATABASE_URL and refuses local files on Vercel',{skip},()=>{
  assert.equal(repo.storageMode({DATABASE_URL:'postgres://x'}),'postgres');
  assert.equal(repo.storageMode({}),'file');
  assert.equal(repo.storageMode({VERCEL:'1'}),'unavailable');
  assert.equal(repo.emptyLedger({LEDGER_DEFAULT_SALARY:'-5'}).salary,0);
});

test('a new database creates the schema and an empty household ledger',{skip},async()=>{
  const ledger=await repo.loadLedger();
  assert.deepEqual([ledger.bills.length,ledger.drafts.length,ledger.salary],[0,0,50000]);
  const tables=(await query(`SELECT table_name FROM information_schema.tables WHERE table_schema=$1 AND table_type='BASE TABLE' ORDER BY 1`,[schema])).map(row=>row.table_name);
  assert.deepEqual(tables,['app_settings','attachments','bank_transactions','bills','cash_income','cash_spend','completed_months','draft_rows','drafts','entries','households','investments','ledger_events','ledgers','salary_receipts','schedules','statement_files','statement_imports']);
  process.env.LEDGER_DEFAULT_SALARY='61000';
  try{assert.equal((await repo.loadLedger()).salary,61000);}finally{process.env.LEDGER_DEFAULT_SALARY='50000';}
});

test('changes persist with version, actor and event log; rejected input changes nothing',{skip},async()=>{
  const month=(await repo.loadLedger()).month;
  await repo.runAction({action:'investment',month,amount:10000,dividends:0},'owner@example.com');
  assert.deepEqual((await repo.loadLedger()).investments[month],{amount:10000,dividends:0});
  const [row]=await query('SELECT version, updated_by FROM households WHERE id=$1',['unit']);
  assert.deepEqual(row,{version:2,updated_by:'owner@example.com'});
  await assert.rejects(repo.runAction({action:'investment',month,amount:-1,dividends:0}),store.LedgerError);
  await assert.rejects(repo.runAction({action:'reset'}),/正式帳本不能重設/);
  assert.equal((await query('SELECT version FROM households WHERE id=$1',['unit']))[0].version,2);
  assert.deepEqual(await query('SELECT action, actor, version FROM ledger_events WHERE ledger_id=$1',['unit']),[{action:'investment',actor:'owner@example.com',version:2}]);
});

test('card bills are one row each, stored as integer cents, and duplicates are rejected',{skip},async()=>{
  const month=(await repo.loadLedger()).month;
  const created=await repo.runAction({action:'manual_draft',month});
  const draft=created.drafts.at(-1);
  await repo.runAction({action:'save_draft',id:draft.id,title:'玉山信用卡',month,due:month+'-07',amount:19058,source:'card'});
  const ledger=await repo.runAction({action:'confirm',id:draft.id,title:'玉山信用卡',month,due:month+'-07',amount:19058,source:'card'});
  assert.equal(ledger.bills.find(bill=>bill.id===draft.id).amount,19058);
  const [bill]=await query('SELECT title, month, amount_cents, source, paid_on FROM bills WHERE id=$1',[draft.id]);
  assert.deepEqual({title:bill.title,month:bill.month,amount_cents:Number(bill.amount_cents),source:bill.source,paid_on:bill.paid_on},
    {title:'玉山信用卡',month,amount_cents:1905800,source:'card',paid_on:null});
  const [view]=await query('SELECT amount_nt FROM v_bills WHERE id=$1',[draft.id]);
  assert.equal(Number(view.amount_nt),19058);
  await assert.rejects(query(
    `INSERT INTO bills (id, household_id, title, month, due, amount_cents, source) VALUES ($1,'unit','玉山信用卡',$2,$3,1905800,'card')`,
    ['dup-card-bill',month,month+'-07']),/duplicate key|unique/i);
});

test('concurrent writes are serialised without losing updates',{skip},async()=>{
  const month=(await repo.loadLedger()).month;const before=(await repo.loadLedger()).drafts.length;
  await Promise.all(Array.from({length:8},()=>repo.runAction({action:'manual_draft',month})));
  assert.equal((await repo.loadLedger()).drafts.length,before+8);
});

test('attachments round-trip and stay scoped to their ledger',{skip},async()=>{
  const bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
  const id=await repo.storeAttachment(new File([bytes],'bill.png',{type:'image/png'}));
  const file=await repo.loadAttachment(id);
  assert.equal(file.type,'image/png');assert.ok(Buffer.from(file.bytes).equals(bytes));
  await assert.rejects(repo.storeAttachment(new File(['x'],'a.txt',{type:'text/plain'})),store.LedgerError);
  const month=(await repo.loadLedger()).month;
  const ledger=await repo.runAction({action:'photo_draft',month,attachmentId:id});
  assert.equal(ledger.drafts.at(-1).attachmentId,id);
  process.env.LEDGER_ID='other';
  try{
    await assert.rejects(repo.loadAttachment(id),/找不到原檔/);
    await assert.rejects(repo.runAction({action:'photo_draft',month,attachmentId:id}),/照片不存在/);
  }finally{process.env.LEDGER_ID='unit';}
  await repo.runAction({action:'delete_draft',id:ledger.drafts.at(-1).id});
  await assert.rejects(repo.loadAttachment(id),/找不到原檔/);
});

test('two ledgers in one database each keep their own salary entry for the same month',{skip},async()=>{
  const month='2026-10';
  const salaryOf=async()=>(await repo.loadLedger()).entries.filter(item=>item.kind==='income'&&item.date.startsWith(month)).map(item=>item.amount);
  try{
    process.env.LEDGER_ID='household-a';
    await repo.runAction({action:'salary',month,amount:68000});
    process.env.LEDGER_ID='household-b';
    await repo.runAction({action:'salary',month,amount:70000});
    assert.deepEqual(await salaryOf(),[70000]);
    await repo.runAction({action:'salary',month,amount:71000});
    assert.deepEqual(await salaryOf(),[71000]);
    process.env.LEDGER_ID='household-a';
    assert.deepEqual(await salaryOf(),[68000]);
    const rows=await query(`SELECT household_id, amount_cents FROM entries WHERE id=$1 ORDER BY household_id`,['salary-'+month]);
    assert.deepEqual(rows.map(row=>[row.household_id,Number(row.amount_cents)]),[['household-a',6800000],['household-b',7100000]]);
  }finally{process.env.LEDGER_ID='unit';}
});

test('the schema migration rekeys an existing entries table by household without losing rows',{skip},async()=>{
  const {SCHEMA_SQL}=require(path.join(compiled,'db-schema.js'));
  const legacy='ledger_legacy_'+process.pid+'_'+Date.now();
  const url=(()=>{const parsed=new URL(base);parsed.searchParams.set('options','-c search_path='+legacy);return parsed.toString();})();
  const client=new pg.Client({connectionString:url});await client.connect();
  try{
    await client.query(`CREATE SCHEMA ${legacy}`);
    await client.query(SCHEMA_SQL);
    const keyOf=async table=>(await client.query(`SELECT a.attname FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey)
      WHERE c.conrelid=$1::regclass AND c.contype='p' ORDER BY array_position(c.conkey,a.attnum)`,[table])).rows.map(row=>row.attname);
    // Back to the pre-fix layout (entries and draft_rows keyed by id alone), holding another household's salary.
    await client.query(`ALTER TABLE entries DROP CONSTRAINT entries_pkey, ADD PRIMARY KEY (id)`);
    await client.query(`ALTER TABLE draft_rows DROP CONSTRAINT draft_rows_pkey, ADD PRIMARY KEY (id)`);
    assert.deepEqual(await keyOf('entries'),['id']);
    await client.query(`INSERT INTO households (id, current_month) VALUES ('old','2026-10')`);
    await client.query(`INSERT INTO entries (id, household_id, entry_date, label, amount_cents, kind) VALUES ('salary-2026-10','old','2026-10-31','月底薪資',6800000,'income')`);
    for(let run=0;run<2;run++)await client.query(SCHEMA_SQL);
    assert.deepEqual(await keyOf('entries'),['household_id','id']);
    assert.deepEqual(await keyOf('draft_rows'),['household_id','id']);
    await client.query(`INSERT INTO households (id, current_month) VALUES ('new','2026-10')`);
    await client.query(`INSERT INTO entries (id, household_id, entry_date, label, amount_cents, kind) VALUES ('salary-2026-10','new','2026-10-31','月底薪資',7000000,'income')`);
    const rows=(await client.query(`SELECT household_id, amount_cents FROM entries ORDER BY household_id`)).rows;
    assert.deepEqual(rows.map(row=>[row.household_id,Number(row.amount_cents)]),[['new',7000000],['old',6800000]]);
  }finally{await client.query(`DROP SCHEMA IF EXISTS ${legacy} CASCADE`).catch(()=>{});await client.end();}
});

test('import script copies a local ledger and photos, and will not overwrite without --force',{skip},async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ledger-import-'));
  const id='11111111-2222-3333-4444-555555555555';
  fs.mkdirSync(path.join(dir,'attachments'));
  fs.writeFileSync(path.join(dir,'attachments',id),'photo');fs.writeFileSync(path.join(dir,'attachments',id+'.json'),JSON.stringify({name:'a.png',type:'image/png'}));
  fs.writeFileSync(path.join(dir,'ledger.json'),JSON.stringify({month:'2026-11',salary:1,synced:false,entries:[],drafts:[],bills:[{id:'b',title:'電費',month:'2026-11',due:'2026-11-20',amount:900,source:'paper',attachmentId:id}]}));
  const run=(...args)=>execFileSync(process.execPath,['scripts/db-import.mjs',...args],{env:{...process.env,LEDGER_DATA_DIR:dir,LEDGER_ID:'imported'},encoding:'utf8',stdio:'pipe'});
  try{
    assert.match(run(),/1 份帳單、0 份草稿、1 張照片/);
    process.env.LEDGER_ID='imported';
    assert.equal((await repo.loadLedger()).totals['2026-11'].expenses,900);
    assert.equal(Number((await query(`SELECT amount_cents FROM bills WHERE id='b'`))[0].amount_cents),90000);
    assert.equal(Buffer.from((await repo.loadAttachment(id)).bytes).toString(),'photo');
    await repo.runAction({action:'manual_draft',month:'2026-11'});
    assert.throws(()=>run(),/已有 .* 次修改，未覆寫/);
    run('--force');assert.equal((await repo.loadLedger()).drafts.length,0);
  }finally{process.env.LEDGER_ID='unit';fs.rmSync(dir,{recursive:true,force:true});}
});

test('statements from Drive are read, reviewed, imported once, and settle their card bill',{skip},async()=>{
  const {spawn}=require('node:child_process');
  const fake=spawn(process.execPath,[path.join(root,'tests/browser/fake-gemini.cjs'),'3119'],{stdio:'ignore'});
  try{
    for(let i=0;i<40;i++){try{if((await fetch('http://127.0.0.1:3119/health')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
    process.env.GEMINI_API_BASE='http://127.0.0.1:3119/v1beta';
    const imports=require(path.join(compiled,'imports.js'));
    await repo.saveGeminiSettings({apiKey:'AIzaE2Etest0000000000000000000000ok42'});
    const pdf=(text,name)=>new File(['%PDF-1.4\n'+text],name,{type:'application/pdf'});
    const card=await imports.receiveFile(pdf('card','測試銀行_2026年11月_信用卡電子帳單.pdf'),'drive-card');
    const account=await imports.receiveFile(pdf('account','測試銀行_2026年12月_綜合對帳單.pdf'),'drive-account');
    const securities=await imports.receiveFile(pdf('sec','丙證券_2026年11月_對帳單.pdf'),'drive-sec');
    assert.equal(securities.needsReading,false);
    assert.equal((await imports.receiveFile(pdf('card','copy.pdf'),null)).id,card.id);
    await imports.readImport(card.id);await imports.readImport(account.id);
    let list=await imports.listImports();
    assert.deepEqual(list.items.map(item=>[item.status,item.retryable]),[['parsed',true],['parsed',true],['failed',false]]);
    assert.ok(list.items[0].checks.every(check=>check.ok));
    await imports.decideImport(card.id,'import','tester');await imports.decideImport(account.id,'import','tester');await imports.decideImport(securities.id,'skip','tester');
    assert.deepEqual((await imports.listImports()).items,[]);
    const rows=await query('SELECT statement_type, kind, amount::int FROM bank_transactions ORDER BY id');
    assert.deepEqual(rows.map(row=>[row.statement_type,row.kind,row.amount]),[['credit_card','card_payment',800],['credit_card','normal',-1100],['credit_card','normal',-400],['account','normal',30000],['account','card_payment',-1500]]);
    assert.deepEqual(await imports.filesToUpload([{id:'drive-card',name:'x'},{id:'new',name:'測試銀行_2026年12月_綜合對帳單.pdf'},{id:'other',name:'other.pdf'}]),{upload:['other'],archive:[]});
    await assert.rejects(imports.decideImport(card.id,'import','tester'),/已處理過/);
    const bill=(await repo.loadLedger()).bills.find(item=>item.title==='測試信用卡');
    assert.deepEqual([bill.amount,bill.due,bill.autoDebit,bill.paidOn],[1500,'2026-12-10',true,'2026-12-10']);
    // The same lines already in the ledger from a full-year export, under a shorter bank name, still count as duplicates.
    await query("UPDATE bank_transactions SET bank='測試', statement_month='2026', source_file='測試_全年明細.pdf' WHERE statement_type='account'");
    const again=await imports.receiveFile(pdf('account again','測試銀行_2026年12月_對帳單.pdf'),'drive-again','測試銀行_2026年12月_對帳單.pdf');
    await imports.readImport(again.id);
    const item=(await imports.listImports()).items.find(entry=>entry.id===again.id);
    assert.equal(item.name,'測試銀行_2026年12月_對帳單.pdf');
    assert.match(item.checks[0].detail,/2 筆交易中有 2 筆.*測試_全年明細\.pdf/);
    await assert.rejects(imports.decideImport(again.id,'import','tester'),/重複計算/);
    // A card statement imported before PDFs were kept: asked for as an archive copy, stored as imported without reading.
    await query("INSERT INTO bank_transactions (txn_date, bank, statement_type, statement_month, account, currency, description, memo, amount, kind, source_file, source_seq) VALUES ('2025-03-02','丁銀行','credit_card','2025-03','','TWD','超市','',-300,'normal','丁銀行_2025年03月_信用卡電子帳單.pdf',1)");
    assert.deepEqual(await imports.filesToUpload([{id:'drive-old',name:'丁銀行_2025年03月_信用卡電子帳單.pdf'},{id:'drive-new',name:'丁銀行_2025年04月_信用卡電子帳單.pdf'}]),{upload:['drive-new','drive-old'],archive:['drive-old']});
    const old=await imports.receiveFile(pdf('old card','x.pdf'),'drive-old','丁銀行_2025年03月_信用卡電子帳單.pdf');
    assert.equal(old.needsReading,false);
    assert.ok(!(await imports.listImports()).items.some(entry=>entry.id===old.id));
    const statement=await imports.cardStatement('丁信用卡','2025-03');
    assert.deepEqual([statement.rows.length,statement.file],[1,{href:`/api/imports/${old.id}/file`,inDrive:false}]);
    assert.deepEqual(await imports.filesToUpload([{id:'drive-old',name:'丁銀行_2025年03月_信用卡電子帳單.pdf'}]),{upload:[],archive:[]});
  }finally{fake.kill();delete process.env.GEMINI_API_BASE;}
});

test('cash purchases move withdrawn cash from daily to one-off spending, or add cash that skipped the bank',{skip},async()=>{
  // Stand-ins for the private views, with fictional figures.
  await query("CREATE VIEW cashflow_monthly AS SELECT '2026-03'::text AS month, 60000 AS salary, 0 AS other_income, 0 AS invest_income, 0 AS onetime_income, 50000 AS daily_spend, 0 AS oneoff_spend, 0 AS invested, true AS complete");
  await query("CREATE VIEW cashflow_daily_groups AS SELECT '2026-03'::text AS month, '現金與儲值'::text AS label, 40000 AS amount");
  const phone=await repo.addCashSpend({month:'2026-03',label:'手機',amount:30000,fromBank:true});
  await repo.addCashSpend({month:'2026-03',label:'二手家具',amount:5000,fromBank:false});
  const data=await repo.loadCashflow();
  assert.deepEqual([data.months[0].dailySpend,data.months[0].oneoffSpend],[20000,35000]);
  assert.deepEqual(data.oneoff.map(item=>item.label).sort(),['二手家具','手機']);
  assert.equal(data.dailyGroups.filter(item=>item.label==='現金與儲值').reduce((sum,item)=>sum+item.amount,0),10000);
  assert.deepEqual(data.cashSpend.map(item=>[item.label,item.fromBank]),[['二手家具',false],['手機',true]]);
  await repo.deleteCashSpend(phone);
  assert.equal((await repo.loadCashflow()).months[0].dailySpend,50000);
  await assert.rejects(repo.deleteCashSpend(phone),/找不到/);
  await query('DROP VIEW cashflow_monthly; DROP VIEW cashflow_daily_groups');
});

test('withdrawals named on import become cash purchases; ones already recorded are listed with the statement',{skip},async()=>{
  const imports=require(path.join(compiled,'imports.js'));
  // A fictional bank statement already read, waiting for a decision.
  const statement={bank:'戊銀行',statementType:'account',statementMonth:'2027-01',accounts:[],rows:[
    {account:'',txnDate:'2027-01-05',description:'現金提 ATM',memo:'',amount:-20000,currency:'TWD',cardPayment:false},
    {account:'',txnDate:'2027-01-05',description:'現金提 ATM',memo:'',amount:-20000,currency:'TWD',cardPayment:false},
    {account:'',txnDate:'2027-01-09',description:'跨行轉 行動網',memo:'',amount:-50000,currency:'TWD',cardPayment:false}]};
  const id='00000000-0000-4000-8000-0000000000aa';
  await query("INSERT INTO statement_imports (id, ledger_id, name, sha256, bytes, status, statement) VALUES ($1, 'unit', '戊銀行_2027年01月_綜合對帳單.pdf', 'sha-cash', '\\x00', 'parsed', $2)",[id,JSON.stringify(statement)]);
  await repo.addCashSpend({month:'2027-01',label:'腳踏車',amount:8000,fromBank:true});
  const item=(await imports.listImports()).items.find(entry=>entry.id===id);
  assert.deepEqual(item.cashRecorded.map(entry=>[entry.label,entry.amount]),[['腳踏車',8000]]);
  await imports.decideImport(id,'import','tester',[{month:'2027-01',label:'手機',amount:20000}]);
  const rows=await query("SELECT label, amount::int, from_bank FROM cash_spend WHERE month='2027-01' ORDER BY label");
  assert.deepEqual(rows.map(row=>[row.label,row.amount,row.from_bank]),[['手機',20000,true],['腳踏車',8000,true]]);
});
