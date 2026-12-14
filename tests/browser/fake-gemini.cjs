// A stand-in for the Gemini API in browser tests: accepts one fictional key and answers with a fixed bill.
const http = require('node:http');
const KEY = 'AIzaE2Etest0000000000000000000000ok42';
const port = Number(process.argv[2] || 3109);
http.createServer((request, response) => {
  if (request.url === '/health') { response.end('ok'); return; }
  if (request.headers['x-goog-api-key'] !== KEY) {
    response.writeHead(400, { 'content-type': 'application/json' });
    response.end('{"error":{"message":"API key not valid. Please pass a valid API key."}}'); return;
  }
  if (request.method === 'GET') { response.end('{"name":"models/test"}'); return; }
  const chunks = []; request.on('data', chunk => chunks.push(chunk));
  request.on('end', () => {
    const prompt = JSON.parse(Buffer.concat(chunks).toString()).contents[0].parts[1].text;
    const name = (prompt.match(/檔名：(\S+)/) || [])[1] || '';
    // Fictional statements: a card bill of 1,500 due 12/10, and the account that pays it on 12/10.
    const answer = !prompt.includes('對帳單') ? { title: '測試水費', amount: 456, due: null, month: null }
      : name.includes('信用卡') ? { bank: '測試銀行', statementType: 'credit_card', statementMonth: '2026-11', amountDue: 1500, dueDate: '2026-12-10', previousBalance: 800, accounts: [],
        transactions: [{ account: '', txnDate: '2026-11-08', description: '自動扣繳', amount: 800, cardPayment: true },
          { account: '1234', txnDate: '2026-11-12', postDate: '2026-11-13', description: '測試超市', amount: -1100 },
          { account: '1234', txnDate: '2026-11-20', postDate: '2026-11-21', description: '測試書店', amount: -400 }] }
      : { bank: '測試銀行', statementType: 'account', statementMonth: '2026-12', accounts: [{ account: '000-111', currency: 'TWD', openingBalance: 10000, closingBalance: 38500 }],
        transactions: [{ account: '000-111', txnDate: '2026-12-05', description: '測試薪資', amount: 30000, balance: 40000 },
          { account: '000-111', txnDate: '2026-12-10', description: '信用卡款', amount: -1500, balance: 38500, cardPayment: true }] };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }] }));
  });
}).listen(port, '127.0.0.1');
