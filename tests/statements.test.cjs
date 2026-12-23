const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=process.cwd();const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'statements-unit-'));
execFileSync(path.join(root,'node_modules/.bin/tsc'),['lib/statements.ts','--outDir',temporary,'--module','commonjs','--target','ES2022','--skipLibCheck','--ignoreConfig']);
const s=require(path.join(temporary,'statements.js'));
test.after(()=>fs.rmSync(temporary,{recursive:true,force:true}));
// Fictional statements only.

test('file names give the bank, type and month',()=>{
  assert.deepEqual(s.hintFromName('甲銀行_2026年3月_信用卡電子帳單.pdf'),{bank:'甲銀行',statementType:'credit_card',statementMonth:'2026-03'});
  assert.deepEqual(s.hintFromName('乙銀行_2026年11月_綜合對帳單.pdf'),{bank:'乙銀行',statementType:'account',statementMonth:'2026-11'});
  assert.equal(s.hintFromName('丙證券_2026年1月_複委託對帳單.pdf').statementType,'securities');
  assert.deepEqual(s.hintFromName('scan.pdf'),{});
});

test('insurance papers are not statements',()=>{
  assert.equal(s.notStatement('甲產險_2026年10月_ABC-123_強制險收據.pdf'),true);
  assert.equal(s.notStatement('乙保險_2026年4月_保單.pdf'),true);
  assert.equal(s.notStatement('甲銀行_2026年3月_信用卡電子帳單.pdf'),false);
});

test('readings are normalized and malformed rows dropped',()=>{
  const statement=s.normalizeStatement({bank:'ignored',statementType:'account',statementMonth:'2026-02',accounts:[{account:'123-***-45',currency:'twd',openingBalance:'1,000',closingBalance:700}],
    transactions:[{account:'123-***-45',txnDate:'2026-02-03',description:' 轉帳 ',amount:-300,balance:700,memo:null,cardPayment:null},{txnDate:'2026-02-30',description:'bad date',amount:1},{txnDate:'2026-02-04',description:'',amount:1}]},'甲銀行_2026年2月_綜合對帳單.pdf');
  assert.equal(statement.bank,'甲銀行');assert.equal(statement.rows.length,1);
  assert.deepEqual(statement.rows[0],{account:'123-***-45',txnDate:'2026-02-03',description:'轉帳',memo:'',amount:-300,balance:700,currency:'TWD',cardPayment:false});
  assert.deepEqual(statement.accounts,[{account:'123-***-45',currency:'TWD',openingBalance:1000,closingBalance:700}]);
  assert.throws(()=>s.normalizeStatement({statementType:'account',transactions:[]},'scan.pdf'),s.StatementError);
});

test('balances and card totals are cross-checked',()=>{
  const account={bank:'甲銀行',statementType:'account',statementMonth:'2026-02',accounts:[{account:'A',currency:'TWD',openingBalance:1000,closingBalance:1500}],
    rows:[{account:'A',txnDate:'2026-02-01',description:'薪資',memo:'',amount:800,balance:1800,currency:'TWD',cardPayment:false},{account:'A',txnDate:'2026-02-02',description:'卡費',memo:'',amount:-300,balance:1500,currency:'TWD',cardPayment:true}]};
  assert.deepEqual(s.checkStatement(account).map(check=>check.ok),[true,true]);
  account.rows[1].amount=-200;
  assert.deepEqual(s.checkStatement(account).map(check=>check.ok),[false,false]);
  const card={bank:'乙銀行',statementType:'credit_card',statementMonth:'2026-02',amountDue:1200,dueDate:'2026-03-10',previousBalance:900,accounts:[],
    rows:[{account:'',txnDate:'2026-02-05',description:'繳款',memo:'',amount:900,currency:'TWD',cardPayment:true},{account:'1234',txnDate:'2026-02-06',description:'超市',memo:'',amount:-1200,currency:'TWD',cardPayment:false}]};
  assert.equal(s.checkStatement(card)[0].ok,true);
  assert.equal(s.checkStatement({...card,amountDue:1000})[0].ok,false);
  // Nothing due this period: a zero bill, still checked.
  assert.equal(s.checkStatement({...card,amountDue:0,previousBalance:900,rows:[card.rows[0]]})[0].ok,true);
  assert.deepEqual(s.cardBill(card),{title:'乙信用卡',month:'2026-02',due:'2026-03-10',amount:1200});
  assert.equal(s.cardBill({...card,bank:'丁商業銀行'}).title,'丁信用卡');
  assert.equal(s.cardBill({...account}),undefined);
});

test('stored rows keep known account spellings and mark card payments',()=>{
  assert.equal(s.matchAccount('12345**789*',['12345**789*']),'12345**789*');
  assert.equal(s.matchAccount('123450*7890',['12345**789*']),'12345**789*');
  assert.equal(s.matchAccount('999',['12345**789*']),'999');
  const rows=s.toTransactionRows({bank:'甲銀行',statementType:'account',statementMonth:'2026-02',accounts:[],
    rows:[{account:'123450*7890',txnDate:'2026-02-02',description:'卡費',memo:'',amount:-300,currency:'TWD',cardPayment:true},{account:'',txnDate:'2026-02-03',description:'早餐',memo:'',amount:-80,currency:'TWD',cardPayment:false}]},['12345**789*']);
  assert.deepEqual(rows.map(row=>[row.account,row.kind,row.source_seq]),[['12345**789*','card_payment',1],['','normal',2]]);
  assert.equal(s.toTransactionRows({bank:'甲銀行',statementType:'debit_card',statementMonth:'2026-02',accounts:[],rows:[{account:'',txnDate:'2026-02-02',description:'x',memo:'',amount:-1,currency:'TWD',cardPayment:false}]},[])[0].kind,'debit_card_detail');
});

test('due dates printed with slashes, dots or ROC years still make a card bill',()=>{
  assert.equal(s.toDate('2027/01/06'),'2027-01-06');
  assert.equal(s.toDate('2027.1.6'),'2027-01-06');
  assert.equal(s.toDate('116/01/06'),'2027-01-06');
  assert.equal(s.toDate('2027-02-30'),undefined);
  assert.equal(s.toDate('01/06'),undefined);
  const statement=s.normalizeStatement({bank:'乙銀行',statementType:'credit_card',statementMonth:'2026-11',amountDue:1200,dueDate:'2027/01/06',previousBalance:500,
    transactions:[{txnDate:'2026/11/20',postDate:'115/11/23',description:'超市',amount:-1200}]},'乙銀行_2026年11月_信用卡帳單.pdf');
  assert.equal(statement.dueDate,'2027-01-06');
  assert.equal(statement.rows[0].txnDate,'2026-11-20');assert.equal(statement.rows[0].postDate,'2026-11-23');
  assert.deepEqual(s.cardBill(statement),{title:'乙信用卡',month:'2026-11',due:'2027-01-06',amount:1200});
});

test('a card statement without a due date is flagged for review',()=>{
  const statement=s.normalizeStatement({bank:'乙銀行',statementType:'credit_card',statementMonth:'2026-11',amountDue:0,transactions:[{txnDate:'2026-11-20',description:'超市',amount:-100}]},'乙銀行_2026年11月_信用卡帳單.pdf');
  assert.ok(s.checkStatement(statement).some(check=>check.label==='繳款期限'&&!check.ok));
  assert.ok(!s.checkStatement({...statement,dueDate:'2026-12-10'}).some(check=>check.label==='繳款期限'));
});
