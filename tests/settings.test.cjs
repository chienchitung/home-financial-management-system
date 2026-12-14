const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=process.cwd();const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'settings-unit-'));
execFileSync(path.join(root,'node_modules/.bin/tsc'),['lib/settings.ts','lib/gemini.ts','--outDir',temporary,'--module','commonjs','--target','ES2022','--skipLibCheck','--ignoreConfig','--types','node']);
const {encryptSecret,decryptSecret,keyHint,validApiKey}=require(path.join(temporary,'settings.js'));
const {readBill,checkKey,parseReading,GeminiError}=require(path.join(temporary,'gemini.js'));
test.after(()=>fs.rmSync(temporary,{recursive:true,force:true}));
const fakeKey='AIzaFAKEfakeFAKEfake0000000000001234';

test('saved keys are encrypted and only readable with the same server secret',()=>{
  const env={AUTH_SECRET:'one'};
  const stored=encryptSecret(fakeKey,env);
  assert.ok(!stored.includes(fakeKey));
  assert.notEqual(stored,encryptSecret(fakeKey,env));
  assert.equal(decryptSecret(stored,env),fakeKey);
  assert.equal(decryptSecret(stored,{AUTH_SECRET:'two'}),undefined);
  assert.equal(decryptSecret('garbage',env),undefined);
  assert.equal(keyHint(fakeKey),'1234');
  assert.ok(validApiKey(fakeKey));assert.ok(!validApiKey('short'));assert.ok(!validApiKey('has spaces in it but long enough'));
});

test('bill readings keep only well-formed fields',()=>{
  assert.deepEqual(parseReading('{"title":" 台灣自來水 ","amount":"1,234","due":"2026-03-15","month":"2026-02"}'),{title:'台灣自來水',amount:1234,due:'2026-03-15',month:'2026-02'});
  assert.deepEqual(parseReading('{"title":null,"amount":-5,"due":"2026-02-30","month":"115-02"}'),{});
  assert.throws(()=>parseReading('not json'),GeminiError);
});

test('reads a bill photo through the API and explains failures',async()=>{
  let request;
  const ok=async(url,init)=>{request={url,init};return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'{"title":"電費","amount":880,"due":"2026-04-02","month":null}'}]}}]}),{status:200});};
  const reading=await readBill({apiKey:fakeKey,model:'test-model',image:{type:'image/jpeg',bytes:Buffer.from('jpeg')},fetch:ok,base:'https://example.test/v1beta'});
  assert.deepEqual(reading,{title:'電費',amount:880,due:'2026-04-02'});
  assert.equal(request.url,'https://example.test/v1beta/models/test-model:generateContent');
  assert.equal(request.init.headers['x-goog-api-key'],fakeKey);
  const body=JSON.parse(request.init.body);
  assert.equal(body.contents[0].parts[0].inline_data.data,Buffer.from('jpeg').toString('base64'));
  assert.equal(body.generationConfig.responseMimeType,'application/json');
  const bad=async()=>new Response('{"error":{"message":"API key not valid"}}',{status:400});
  await assert.rejects(checkKey({apiKey:fakeKey,fetch:bad}),/無效/);
  await assert.rejects(checkKey({apiKey:fakeKey,fetch:async()=>new Response('',{status:429})}),/上限/);
  await assert.rejects(checkKey({apiKey:fakeKey,model:'../evil',fetch:ok}),/模型名稱/);
});
