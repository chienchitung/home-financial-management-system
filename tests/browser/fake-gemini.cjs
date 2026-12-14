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
  let size = 0; request.on('data', chunk => { size += chunk.length; });
  request.on('end', () => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ title: '測試水費', amount: 456, due: null, month: null }) }] } }] }));
  });
}).listen(port, '127.0.0.1');
