import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

test.beforeEach(async ({ request }) => { const response=await request.post('/api/ledger',{data:{action:'reset'}});expect(response.ok()).toBeTruthy(); });

test('monthly checklist, editing, payment reversal and recoverable voiding', async ({ page, request }, info) => {
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  const initial=await (await request.get('/api/ledger')).json();const month=initial.month;
  await page.goto('/');await page.getByRole('button',{name:'帳單',exact:true}).click();
  // Income comes from statements on the overview; the bills page only tracks bills.
  await expect(page.getByRole('button',{name:'收入與投資',exact:true})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'每月收支'})).toHaveCount(0);
  await page.getByRole('button',{name:/^固定帳單設定/}).click();
  const settings=page.locator('form.settings-form');
  await settings.getByLabel('名稱',{exact:true}).fill('電信測試');
  await settings.getByLabel('自動扣款',{exact:true}).check();
  await settings.getByRole('button',{name:'加入固定清單'}).click();
  await expect(page.getByRole('button',{name:'本月帳單都已加入'})).toBeDisabled();
  await page.getByRole('button',{name:'加入帳單',exact:true}).click();
  const editor=page.getByRole('region',{name:'核對草稿'});
  await editor.getByLabel('應繳金額',{exact:true}).fill('1299');
  await editor.getByRole('button',{name:'儲存到帳本'}).click();
  await expect(page.locator('#month-checklist')).toContainText('固定帳單已收到 1／1 份');
  await page.getByRole('button',{name:'本月帳單都已加入'}).click();
  await expect(page.getByRole('region',{name:'本月進度'})).toContainText('2／2');
  const unpaidRow=page.locator('.record').filter({has:page.getByRole('button',{name:'電信測試',exact:true})});
  await expect(unpaidRow).toContainText('自動扣款');
  await unpaidRow.getByRole('button',{name:'記為已繳'}).click();
  await page.getByRole('button',{name:'儲存繳款',exact:true}).click();
  await expect(page.locator('.floating-notice')).toContainText('已記為已繳');
  await page.getByRole('button',{name:'帳單',exact:true}).click();
  const row=page.locator('#month-checklist .record').filter({has:page.getByRole('button',{name:'電信測試',exact:true})});
  await expect(row.locator('.badge')).toHaveText('已繳');
  await row.getByRole('button',{name:'撤銷已繳'}).click();
  await expect(row.getByRole('button',{name:'記為已繳'})).toBeVisible();
  await row.getByRole('button',{name:'電信測試',exact:true}).click();
  await page.getByRole('region',{name:'修改帳單'}).getByLabel('應繳金額',{exact:true}).fill('1399');
  await page.getByRole('button',{name:'儲存修改'}).click();
  await expect(page.getByRole('region',{name:'本月資料完整度'})).toContainText('帳單待確認');
  await row.getByRole('button',{name:'電信測試',exact:true}).click();
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'移除此帳單'}).click();
  await page.getByText('已移除清單（1）',{exact:true}).click();
  await page.getByRole('button',{name:'恢復帳單'}).click();
  await expect(page.locator('.floating-notice')).toContainText('已恢復帳單');
  const saved=await (await request.get('/api/ledger')).json();
  expect(saved.totals[month].expenses).toBe(1399);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
  await page.getByRole('button',{name:'總覽',exact:true}).click();
  mkdirSync('artifacts',{recursive:true});await page.screenshot({path:join('artifacts',`monthly-review-${info.project.name}.png`)});
  expect(errors).toEqual([]);
});

test('original photo persists and reloads', async ({ page, request }) => {
  await page.goto('/');
  await page.getByRole('button',{name:'帳單',exact:true}).click();
  const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
  await page.getByLabel('上傳帳單照片').setInputFiles({name:'sample.png',mimeType:'image/png',buffer:image});
  await expect(page.getByRole('link',{name:'開啟／下載原始照片'})).toBeVisible();
  const editor=page.getByRole('region',{name:'核對草稿'});
  await expect(editor.getByLabel('應繳金額',{exact:true})).toHaveValue('');
  const month=await page.getByLabel('查看月份',{exact:true}).inputValue();
  await editor.getByLabel('帳單名稱').fill('中華電信');await editor.getByLabel('應繳金額',{exact:true}).fill('699');await editor.getByLabel('繳費期限').fill(month+'-24');
  await page.getByRole('button',{name:'儲存到帳本'}).click();await page.reload();
  await page.getByRole('button',{name:'帳單',exact:true}).click();
  await page.getByRole('button',{name:'中華電信',exact:true}).click();
  const href=await page.getByRole('link',{name:'開啟／下載原始照片'}).getAttribute('href');
  const result=await request.get(href!);expect(result.ok()).toBeTruthy();expect(result.headers()['content-type']).toBe('image/png');expect((await result.body()).equals(image)).toBeTruthy();
});

test('beginner guidance, partial drafts, deletion and visible settings feedback', async ({ page, request }, info) => {
  await page.goto('/');
  await page.getByRole('button',{name:'帳單',exact:true}).click();
  await expect(page.getByRole('region',{name:'本月進度'})).toBeInViewport();
  await page.getByRole('button',{name:'設定固定帳單',exact:true}).click();
  const title=page.locator('#fixed-settings').getByLabel('名稱',{exact:true});
  await expect(title).toBeFocused();await expect(title).toBeInViewport();
  await title.fill('管理費');
  await page.getByRole('button',{name:'加入固定清單',exact:true}).click();
  await expect(page.locator('.saved-next')).toBeInViewport();
  await page.getByRole('button',{name:'前往加入本月帳單'}).click();
  await expect(page.locator('#month-checklist')).toBeInViewport();
  await page.getByRole('button',{name:'新增帳單',exact:true}).click();
  const editor=page.getByRole('region',{name:'核對草稿'});
  await expect(editor.getByLabel('應繳金額',{exact:true})).toHaveValue('');
  await editor.getByLabel('帳單名稱').fill('停車費');
  await editor.getByRole('button',{name:'保留，稍後再填'}).click();
  await expect(editor).toHaveCount(0);
  await page.locator('#month-checklist .record').filter({hasText:'停車費'}).getByRole('button',{name:'核對',exact:true}).click();
  await expect(editor.getByLabel('帳單名稱')).toHaveValue('停車費');
  await expect(editor.getByLabel('應繳金額',{exact:true})).toHaveValue('');
  const month=await page.getByLabel('查看月份',{exact:true}).inputValue();
  await editor.getByLabel('應繳金額',{exact:true}).fill('1500');
  await editor.getByLabel('繳費期限').fill(month+'-28');
  await editor.getByRole('button',{name:'儲存到帳本'}).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  let saved=await (await request.get('/api/ledger')).json();
  expect(saved.bills.find((b:any)=>b.title==='停車費').amount).toBe(1500);
  await page.getByRole('button',{name:'新增帳單',exact:true}).click();
  page.once('dialog',dialog=>dialog.accept());
  await editor.getByRole('button',{name:'刪除草稿',exact:true}).click();
  saved=await (await request.get('/api/ledger')).json();expect(saved.drafts).toHaveLength(0);
  await page.getByRole('button',{name:'總覽',exact:true}).click();
  await page.screenshot({path:join('artifacts',`usability-fixed-home-${info.project.name}.png`)});
});

test('unsaved changes can be kept, discarded or saved before navigation', async ({ page, request }) => {
  await page.goto('/');await page.getByRole('button',{name:'帳單',exact:true}).click();
  await page.getByRole('button',{name:'新增帳單',exact:true}).click();
  const editor=page.getByRole('region',{name:'核對草稿'});
  await editor.getByLabel('帳單名稱').fill('瓦斯費');
  await page.getByRole('button',{name:'總覽',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'還有尚未儲存的修改'});
  await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'繼續編輯'}).click();
  await expect(editor.getByLabel('帳單名稱')).toHaveValue('瓦斯費');
  let data=await (await request.get('/api/ledger')).json();
  await page.getByLabel('查看月份',{exact:true}).fill('2026-01');
  await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'放棄修改'}).click();
  await expect(page.getByLabel('查看月份',{exact:true})).toHaveValue('2026-01');
  await page.getByLabel('查看月份',{exact:true}).fill(data.month);
  await page.getByRole('button',{name:'新增帳單',exact:true}).click();
  await page.getByLabel('帳單名稱').fill('尚未完成');
  await page.getByRole('button',{name:'總覽',exact:true}).click();
  await dialog.getByRole('button',{name:'儲存並離開'}).click();
  await expect(page.getByRole('region',{name:'核對草稿'})).toBeVisible();
  await expect(page.getByLabel('應繳金額',{exact:true})).toBeFocused();
  data=await (await request.get('/api/ledger')).json();expect(data.bills.some((b:any)=>b.title==='尚未完成')).toBe(false);
});

test('failed save keeps edits and saving again works', async ({ page, request }) => {
  await page.goto('/');await page.getByRole('button',{name:'帳單',exact:true}).click();
  await page.getByRole('button',{name:'新增帳單',exact:true}).click();
  const editor=page.getByRole('region',{name:'核對草稿'});
  await editor.getByLabel('帳單名稱').fill('網路費');
  await editor.getByLabel('應繳金額',{exact:true}).fill('899');
  const month=await page.getByLabel('查看月份',{exact:true}).inputValue();
  await editor.getByLabel('繳費期限').fill(month+'-20');
  await page.route('**/api/ledger',async route=>{
    if(route.request().method()==='POST')await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'儲存暫時失敗，請重試。'})});
    else await route.continue();
  });
  await page.getByRole('button',{name:'總覽',exact:true}).click();
  await page.getByRole('button',{name:'儲存並離開',exact:true}).click();
  await expect(page.locator('.floating-notice').getByRole('alert')).toContainText('儲存暫時失敗');
  await expect(editor.getByLabel('帳單名稱')).toHaveValue('網路費');
  await expect(editor.getByLabel('應繳金額',{exact:true})).toHaveValue('899');
  await page.unroute('**/api/ledger');
  await editor.getByRole('button',{name:'儲存到帳本'}).click();
  await expect(page.locator('#month-checklist')).toContainText('網路費');
  const data=await (await request.get('/api/ledger')).json();
  expect(data.bills.find((b:any)=>b.title==='網路費').amount).toBe(899);
});

test('large photos are shrunk in the browser before upload', async ({ page, request }) => {
  await page.goto('/');await page.getByRole('button',{name:'帳單',exact:true}).click();
  // A 4000x3000 noisy PNG, far above the hosted upload limit.
  const png=Buffer.from(await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=4000;canvas.height=3000;
    const context=canvas.getContext('2d')!;const image=context.createImageData(4000,3000);
    for(let index=0;index<image.data.length;index+=4){image.data[index]=Math.random()*255;image.data[index+1]=Math.random()*255;image.data[index+2]=Math.random()*255;image.data[index+3]=255;}
    context.putImageData(image,0,0);return canvas.toDataURL('image/png').split(',')[1];}),'base64');
  expect(png.length).toBeGreaterThan(8*1024*1024);
  await page.getByLabel('上傳帳單照片').setInputFiles({name:'scan.png',mimeType:'image/png',buffer:png});
  const link=page.getByRole('link',{name:'開啟／下載原始照片'});await expect(link).toBeVisible();
  const stored=await request.get((await link.getAttribute('href'))!);
  expect(stored.headers()['content-type']).toBe('image/jpeg');
  const bytes=await stored.body();expect(bytes.length).toBeLessThan(4*1024*1024);
  const size=await page.evaluate(async src=>{const image=new Image();image.src=src;await image.decode();return [image.naturalWidth,image.naturalHeight];},(await link.getAttribute('href'))!);
  expect(size).toEqual([2000,1500]);
});

test('collapsing fixed-bill settings asks before dropping unsaved edits', async ({ page }) => {
  await page.goto('/');await page.getByRole('button',{name:'帳單',exact:true}).click();
  const toggle=page.getByRole('button',{name:/^固定帳單設定/});
  await toggle.click();
  await page.locator('#fixed-settings').getByLabel('名稱',{exact:true}).fill('網路費');
  await toggle.click();
  const dialog=page.getByRole('dialog',{name:'還有尚未儲存的修改'});
  await expect(dialog).toBeVisible();await dialog.getByRole('button',{name:'繼續編輯'}).click();
  await expect(page.locator('#fixed-settings').getByLabel('名稱',{exact:true})).toHaveValue('網路費');
});

test('overview chart shows a month\'s amounts on hover or tap', async ({ page }, info) => {
  // Fictional statement figures; the real ones live only in the database.
  const months=Array.from({length:6},(_,i)=>({month:`2026-0${i+1}`,salary:60000,otherIncome:0,investIncome:i===1?5000:0,onetimeIncome:i===0?50000:0,
    dailySpend:30000+i*1000,oneoffSpend:i===4?250000:0,invested:10000,bought:15000,dca:12000,complete:true}));
  await page.route('**/api/cashflow',route=>route.fulfill({json:{available:true,months,oneoff:[{month:'2026-05',label:'家具家電',amount:250000}],
    incomeOneoff:[{month:'2026-01',label:'年終／獎金',amount:50000}],cash:{month:'2026-06',amount:330000},
    dailyGroups:[{month:'2026-01',label:'餐飲',amount:120000},{month:'2026-03',label:'交通',amount:60000},{month:'2026-04',label:'餐飲',amount:15000}]}}));
  await page.goto('/');
  // Salary 360000 less daily 195000; everything 415000 in, 445000 out; 330000 over a 32500 monthly average.
  const facts=page.locator('.summary-facts');
  await expect(facts.locator('div').filter({hasText:'薪資儲蓄率'}).locator('dd')).toHaveText('46%');
  await expect(facts.locator('div').filter({hasText:'實際儲蓄率'}).locator('dd')).toHaveText('-7%');
  await expect(facts.locator('div').filter({hasText:'緊急預備金'}).locator('dd')).toHaveText('10.2 個月');
  // Six months: 135000 on food is 22500 a month and 69% of the 195000 classified.
  const groups=page.getByRole('region',{name:'日常支出花在哪裡'}).locator('li');
  await expect(groups).toHaveCount(2);
  await expect(groups.first()).toContainText('餐飲');
  await expect(groups.first().locator('b')).toHaveText('NT$ 22,50069%');
  const hits=page.getByRole('group',{name:'每月金額，移到或點選月份查看'}).getByRole('button');
  await expect(hits).toHaveCount(6);
  // Point at the drawn bar itself, not the hover area: the two must line up at every width.
  await page.locator('.bars-wrap').scrollIntoViewIfNeeded();
  for (const [index,selector] of [[4,'rect.income'],[2,'rect.daily'],[5,'rect.daily']] as const) {
    const bar=(await page.locator('.bars '+selector).nth(index).boundingBox())!;
    if (info.project.name==='mobile') await page.touchscreen.tap(bar.x+bar.width/2,bar.y+bar.height-3);
    else await page.mouse.move(bar.x+bar.width/2,bar.y+bar.height-3);
    await expect(page.getByRole('tooltip').locator('b')).toHaveText(`2026 年 ${index+1} 月`);
  }
  const bar=(await page.locator('.bars rect.income').nth(4).boundingBox())!;
  if (info.project.name==='mobile') await page.touchscreen.tap(bar.x+bar.width/2,bar.y+bar.height-3);
  else await page.mouse.move(bar.x+bar.width/2,bar.y+bar.height-3);
  const tip=page.getByRole('tooltip');
  await expect(tip).toContainText('2026 年 5 月');
  await expect(tip).toContainText('NT$ 60,000');await expect(tip).toContainText('NT$ 34,000');
  await expect(tip).toContainText('NT$ 250,000');await expect(tip).toContainText('NT$ -224,000');
  // Every month's card stays inside the chart, including middle months on a narrow phone where neither side has room.
  for (let index=0;index<6;index++) {
    const hit=(await hits.nth(index).boundingBox())!;
    if (info.project.name==='mobile') await page.touchscreen.tap(hit.x+hit.width/2,hit.y+hit.height-10);
    else await page.mouse.move(hit.x+hit.width/2,hit.y+hit.height-10);
    await expect(tip.locator('b')).toHaveText(`2026 年 ${index+1} 月`);
    const [box,chart]=await Promise.all([tip.boundingBox(),page.locator('.bars-scroll').boundingBox()]);
    expect(box!.x).toBeGreaterThanOrEqual(chart!.x);expect(box!.x+box!.width).toBeLessThanOrEqual(chart!.x+chart!.width+1);
  }
  // Back to May for the closing checks below.
  if (info.project.name==='mobile') await page.touchscreen.tap(bar.x+bar.width/2,bar.y+bar.height-3);
  else await page.mouse.move(bar.x+bar.width/2,bar.y+bar.height-3);
  await expect(tip.locator('b')).toHaveText('2026 年 5 月');
  if (info.project.name!=='mobile') { await page.mouse.move(0,0); await expect(tip).toHaveCount(0); }
  else {
    // Phones have no hover to leave: tapping anywhere else closes the card, even where the tap moves no focus (iOS Safari).
    await page.locator('.bar-hit').nth(4).evaluate(el=>el.addEventListener('focusout',event=>event.stopPropagation()));
    const heading=(await page.getByRole('heading',{name:'每月收入與支出'}).boundingBox())!;
    await page.touchscreen.tap(heading.x+5,heading.y+5); await expect(tip).toHaveCount(0);
  }
  await hits.nth(1).focus();await expect(tip).toContainText('2026 年 2 月');await expect(tip).toContainText('NT$ 65,000');
  await hits.nth(0).focus();await expect(tip.locator('.onetime')).toContainText('一次性收入NT$ 50,000');
  await expect(tip.locator('.total')).toContainText('NT$ 80,000');
  await expect(page.getByRole('region',{name:'一次性收入'})).toContainText('年終／獎金');
  await expect(page.getByRole('region',{name:'平均每月收支'})).toContainText('經常性收入');
  const invest=page.getByRole('region',{name:'投資淨投入'});
  await expect(invest).toContainText('平均每月淨投入NT$ 10,000');await expect(invest).toContainText('平均每月定期定額NT$ 12,000');await expect(invest).toContainText('平均每月買進NT$ 15,000');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
  const svg=await page.locator('svg.bars').evaluate(el=>[Math.round(el.getBoundingClientRect().width),Number(el.getAttribute('width'))]);
  expect(svg[0]).toBe(Math.round(svg[1]));
});

test('assets tab totals each institution and shows an earlier month on click', async ({ page }) => {
  // Fictional balances; the real ones live only in the database.
  const row=(month:string,institution:string,label:string,amountTwd:number,asOf:string,extra={})=>({month,kind:'bank',institution,label,currency:'TWD',amount:amountTwd,amountTwd,asOf,...extra});
  await page.route('**/api/assets',route=>route.fulfill({json:{available:true,rates:[{currency:'USD',rate:30,asOf:'2026-03-10'}],rows:[
    row('2026-01','甲銀行','台幣存款',100000,'2026-01-30'),row('2026-01','乙證券','台股',500000,'2026-01-31',{kind:'securities'}),
    row('2026-02','甲銀行','台幣存款',120000,'2026-02-27'),row('2026-02','乙證券','台股',540000,'2026-02-28',{kind:'securities'}),
    row('2026-02','丙銀行','外幣存款（USD）',30000,'2026-01-15',{currency:'USD',amount:1000})],
    holdings:[
      {month:'2026-01',asOf:'2026-01-31',broker:'乙證券',market:'TW',symbol:'0099',name:'測試ETF',currency:'TWD',shares:1000,cost:250000,value:300000,gain:50000,dividends:1000},
      {month:'2026-01',asOf:'2026-01-31',broker:'乙證券',market:'TW',symbol:'9999',name:'測試個股',currency:'TWD',shares:100,cost:150000,value:200000,gain:50000,dividends:null},
      {month:'2026-02',asOf:'2026-02-28',broker:'乙證券',market:'TW',symbol:'0099',name:'測試ETF',currency:'TWD',shares:1120,cost:280000,value:340000,gain:60000,dividends:1500},
      {month:'2026-02',asOf:'2026-02-28',broker:'乙證券',market:'TW',symbol:'9999',name:'測試個股',currency:'TWD',shares:100,cost:150000,value:200000,gain:50000,dividends:null}]}}));
  await page.goto('/');
  await page.getByRole('button',{name:'資產',exact:true}).click();
  const holdings=page.getByRole('region',{name:'持股明細'});
  await expect(holdings).toContainText('NT$ 540,000');await expect(holdings.getByRole('row',{name:/測試ETF/})).toContainText('+120');
  await expect(holdings.getByRole('row',{name:/測試ETF/})).toContainText('63%');
  const total=page.getByRole('region',{name:'總資產'});
  await expect(total).toContainText('NT$ 690,000');await expect(total).toContainText('較上月 +NT$ 90,000');
  const list=page.getByRole('region',{name:'各機構餘額'});
  await expect(list).toContainText('丙銀行');await expect(list).toContainText('USD 1,000');await expect(list).toContainText('資料只到 1/15');
  await page.getByRole('group',{name:'每月底資產，點選月份查看明細'}).getByRole('button').first().click();
  await expect(total).toContainText('NT$ 600,000');await expect(list).not.toContainText('丙銀行');
  await expect(holdings).toContainText('NT$ 500,000');await expect(holdings).not.toContainText('+120');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
});

test('bill reading: save a Gemini key in settings, read a photo, then remove the key', async ({ page }, info) => {
  await page.goto('/');
  await page.locator('.account-chip').click();await page.getByRole('menuitem',{name:'設定'}).click();
  const dialog=page.getByRole('dialog',{name:'設定'});
  await expect(dialog.locator('.key-status').first()).toContainText('尚未設定');
  // Drive import needs the database; local storage says so.
  await expect(dialog.getByRole('region',{name:'Google Drive 自動匯入'})).toContainText(info.project.name.includes('postgres')?'還沒有同步金鑰':'本機模式無法使用');
  await dialog.getByLabel('API key').fill('AIzaWRONG000000000000000000000000000');
  await dialog.getByRole('button',{name:'儲存並測試'}).click();
  await expect(dialog.getByRole('alert')).toContainText('無效');
  await dialog.getByLabel('API key').fill('AIzaE2Etest0000000000000000000000ok42');
  await dialog.getByRole('button',{name:'儲存並測試'}).click();
  await expect(dialog.locator('.key-status').first()).toContainText('••••ok42');await expect(dialog.locator('.pill').first()).toHaveText('已啟用');
  await expect(dialog.getByLabel('API key')).toHaveValue('');
  try{
    await dialog.getByRole('button',{name:'關閉設定'}).click();await expect(dialog).toBeHidden();
    await page.getByRole('button',{name:'帳單',exact:true}).click();
    const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
    await page.getByLabel('上傳帳單照片').setInputFiles({name:'water.png',mimeType:'image/png',buffer:image});
    await expect(page.locator('.floating-notice')).toContainText('已辨識照片內容');
    const editor=page.getByRole('region',{name:'核對草稿'});
    await expect(editor.getByLabel('帳單名稱')).toHaveValue('測試水費');
    await expect(editor.getByLabel('應繳金額',{exact:true})).toHaveValue('456');
    await expect(editor.getByLabel('繳費期限')).toHaveValue('');
  }finally{
    await page.locator('.account-chip').click();await page.getByRole('menuitem',{name:'設定'}).click();
    await dialog.getByRole('button',{name:'移除 key'}).click();
    await expect(dialog.locator('.key-status').first()).toContainText('尚未設定');
  }
});

test('a bill with nothing due shows as 免繳 and is not listed as unpaid', async ({ page, request }) => {
  const month=(await (await request.get('/api/ledger')).json()).month;
  let ledger=await (await request.post('/api/ledger',{data:{action:'manual_draft',month}})).json();
  const draft=ledger.drafts.at(-1);
  await request.post('/api/ledger',{data:{action:'confirm',id:draft.id,title:'測試信用卡',month,due:month+'-28',amount:0,source:'card'}});
  await page.goto('/');
  await expect(page.getByRole('region',{name:'未繳帳單'})).toContainText('目前沒有待繳帳單');
  await page.getByRole('button',{name:'帳單',exact:true}).click();
  const row=page.locator('.record',{hasText:'測試信用卡'});
  await expect(row.locator('.badge')).toHaveText('免繳');
  await expect(row.getByRole('button',{name:'記為已繳'})).toHaveCount(0);
});

test('the account chip waits for the session instead of flashing the local label', async ({ page }) => {
  let release=()=>{};const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/auth/session',async route=>{await gate;await route.continue();});
  await page.goto('/');
  await expect(page.getByRole('status',{name:'讀取帳號中'})).toBeVisible();
  await expect(page.getByText('本機帳本',{exact:true})).toHaveCount(0);
  release();
  await expect(page.getByRole('button',{name:'帳號：本機帳本'})).toBeVisible();
  await expect(page.getByRole('status',{name:'讀取帳號中'})).toHaveCount(0);
});

test('the bills tab ranks this month\'s cards and household bills', async ({ page, request }) => {
  const month=(await (await request.get('/api/ledger')).json()).month;
  const add=async(fields:Record<string,unknown>)=>{
    const ledger=await (await request.post('/api/ledger',{data:{action:'manual_draft',month}})).json();
    await request.post('/api/ledger',{data:{action:'confirm',id:ledger.drafts.at(-1).id,month,due:month+'-28',...fields}});
  };
  await add({title:'甲銀行信用卡',amount:3000,source:'card'});
  await add({title:'乙銀行信用卡',amount:9000,source:'card'});
  await add({title:'電費',amount:1500,source:'paper'});
  await page.goto('/');
  await page.getByRole('button',{name:'帳單',exact:true}).click();
  const panel=page.getByRole('region',{name:'本月帳單排行'});
  await expect(panel.locator('.card .breakdown-label')).toHaveText(['乙銀行','甲銀行']);
  await expect(panel.locator('.card .breakdown-head')).toContainText('NT$ 12,000');
  await expect(panel.locator('.household li')).toContainText(['電費']);
  await expect(panel.locator('.household li')).toContainText('11%');
});


test('the settings sheet shows its content instead of collapsing', async ({ page }) => {
  await page.goto('/');
  await page.locator('.account-chip').click();await page.getByRole('menuitem',{name:'設定'}).click();
  const dialog=page.getByRole('dialog',{name:'設定'});
  await expect(dialog).toBeVisible();
  // The body must keep its own height: in iOS Safari a flex: 1 body collapsed to a few pixels.
  const flex=await dialog.locator('.sheet-body').evaluate(el=>getComputedStyle(el).flexBasis);
  expect(flex).toBe('auto');
  const body=(await dialog.locator('.sheet-body').boundingBox())!;
  expect(body.height).toBeGreaterThan(200);
  await expect(dialog.getByLabel('API key')).toBeInViewport();
});

test('fixed-bill settings keep checkboxes small and fields inside the card', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button',{name:'帳單',exact:true}).click();
  await page.getByRole('button',{name:/固定帳單設定/}).click();
  const panel=page.getByRole('region',{name:'固定帳單設定'});
  const card=(await panel.boundingBox())!;
  for (const name of ['自動扣款','固定帳單由信用卡代繳']) {
    const box=(await panel.getByRole('checkbox',{name}).boundingBox())!;
    expect(box.width).toBeLessThan(24);
    const label=(await panel.locator('.check-label',{hasText:name}).boundingBox())!;
    expect(label.height).toBeLessThan(48);
  }
  for (const name of ['起始月份','最後一期（選填）']) {
    const box=(await panel.getByLabel(name).boundingBox())!;
    expect(box.x+box.width).toBeLessThanOrEqual(card.x+card.width);
  }
});

test('a saved bill can be removed straight from its row', async ({ page, request }) => {
  const month=(await (await request.get('/api/ledger')).json()).month;
  const ledger=await (await request.post('/api/ledger',{data:{action:'manual_draft',month}})).json();
  await request.post('/api/ledger',{data:{action:'confirm',id:ledger.drafts.at(-1).id,title:'測試水費',month,due:month+'-28',amount:220,source:'paper'}});
  await page.goto('/');
  await page.getByRole('button',{name:'帳單',exact:true}).click();
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('#month-checklist').getByRole('button',{name:'移除 測試水費'}).click();
  await expect(page.locator('#month-checklist .record',{hasText:'測試水費'})).toHaveCount(0);
  await expect(page.locator('details.removed summary')).toContainText('已移除清單（1）');
});

test('overview switches between the last 12 months and a calendar year', async ({ page }) => {
  // Fictional statement figures; the real ones live only in the database.
  const months=['2025-11','2025-12','2026-01','2026-02'].map((month,i)=>({month,salary:60000,otherIncome:0,investIncome:0,onetimeIncome:0,
    dailySpend:20000+i*10000,oneoffSpend:0,invested:0,complete:true}));
  await page.route('**/api/cashflow',route=>route.fulfill({json:{available:true,months,oneoff:[]}}));
  await page.goto('/');
  const hits=page.getByRole('group',{name:'每月金額，移到或點選月份查看'}).getByRole('button');
  await expect(hits).toHaveCount(4);
  const period=page.getByRole('group',{name:'計算期間'});
  const menu=period.getByLabel('年份'),older=period.getByRole('button',{name:'上一年'}),newer=period.getByRole('button',{name:'下一年'});
  await expect(newer).toBeDisabled();
  // The menu jumps to any year; the arrows step one year at a time.
  await menu.selectOption('2025');
  await expect(period.getByRole('button',{name:'近 12 個月'})).toHaveAttribute('aria-pressed','false');
  await expect(hits).toHaveCount(2);
  await expect(page.getByText('依 2025 年 11 月–12 月，共 2 個月的對帳單計算')).toBeVisible();
  await expect(older).toBeDisabled();
  await newer.click();
  await expect(menu).toHaveValue('2026');
  await expect(hits).toHaveCount(2);
  await period.getByRole('button',{name:'近 12 個月'}).click();
  await expect(hits).toHaveCount(4);
  await older.click();
  await expect(menu).toHaveValue('2026');
});

test('cash income can be added and deleted from the overview', async ({ page }) => {
  // Fictional figures; the cash entries are mocked so the test touches no database.
  let items=[{id:'00000000-0000-4000-8000-000000000001',month:'2026-02',label:'稿費',amount:3000}];
  const months=[row('2026-01'),row('2026-02')];
  function row(month:string){return {month,salary:50000,otherIncome:0,investIncome:0,onetimeIncome:0,dailySpend:20000,oneoffSpend:0,invested:0,complete:true};}
  await page.route('**/api/cashflow',route=>route.fulfill({json:{available:true,months,oneoff:[],cashIncome:items}}));
  const posted:unknown[]=[];
  await page.route('**/api/cash-income**',async route=>{
    if (route.request().method()==='POST') { const body=route.request().postDataJSON(); posted.push(body);
      items=[{id:'00000000-0000-4000-8000-000000000002',...body},...items]; return route.fulfill({json:{id:'x'}}); }
    items=items.filter(item=>!route.request().url().includes(item.id)); return route.fulfill({json:{ok:true}});
  });
  await page.goto('/');
  const editor=page.locator('details.cash-income');
  await editor.locator('summary').click();
  await expect(editor.locator('summary')).toHaveText('現金收入（1 筆）');
  await editor.getByLabel('月份').fill('2026-02');
  await editor.getByLabel('項目').fill('講師費');
  await editor.getByLabel('金額').fill('9000');
  await editor.getByRole('button',{name:'新增'}).click();
  await expect(editor.getByRole('status')).toHaveText('已記下這筆現金收入。');
  expect(posted).toEqual([{month:'2026-02',label:'講師費',amount:9000}]);
  await expect(editor.locator('summary')).toHaveText('現金收入（2 筆）');
  page.once('dialog',dialog=>dialog.accept());
  await editor.getByRole('button',{name:'刪除 2026-02 稿費'}).click();
  await expect(editor.locator('summary')).toHaveText('現金收入（1 筆）');
});

test('a pending card statement\'s due date and amount can be corrected in place', async ({ page }) => {
  // Fictional statement; the AI left the due date out.
  const statement:Record<string,unknown>={bank:'乙銀行',statementType:'credit_card',statementMonth:'2026-11',amountDue:1200,previousBalance:500,accounts:[],
    rows:[{account:'',txnDate:'2026-11-20',description:'超市',memo:'',amount:-1200,currency:'TWD',cardPayment:false}]};
  const item=()=>({id:'00000000-0000-4000-8000-000000000001',name:'乙銀行_2026年11月_信用卡帳單.pdf',status:'parsed',createdAt:'2026-12-22 08:00',retryable:true,statement:{...statement},checks:[]});
  const sent:unknown[]=[];
  await page.route('**/api/imports',route=>route.fulfill({json:{available:true,items:[item()]}}));
  await page.route('**/api/imports/*',async route=>{const body=route.request().postDataJSON();sent.push(body);Object.assign(statement,body.changes);
    await route.fulfill({json:{available:true,items:[item()]}});});
  await page.goto('/');
  const card=page.getByRole('article').filter({hasText:'乙銀行'});
  const due=card.getByLabel('繳款期限');
  await expect(due).toHaveValue('');
  await due.fill('2027-01-06');
  await expect(page.getByRole('status')).toContainText('已更新');
  await expect(due).toHaveValue('2027-01-06');
  const amount=card.getByLabel('本期應繳');
  await amount.fill('1250');await amount.blur();
  await expect(amount).toHaveValue('1250');
  expect(sent).toEqual([{action:'edit',changes:{dueDate:'2027-01-06'}},{action:'edit',changes:{amountDue:1250}}]);
});

test('a card bill shows its statement lines and a link to the PDF', async ({ page, request }) => {
  const month=(await (await request.get('/api/ledger')).json()).month;
  const ledger=await (await request.post('/api/ledger',{data:{action:'manual_draft',month}})).json();
  await request.post('/api/ledger',{data:{action:'confirm',id:ledger.drafts.at(-1).id,title:'乙信用卡',month,due:month+'-20',amount:1200,source:'card'}});
  // Fictional statement lines.
  let asked='';
  await page.route('**/api/card-statement**',route=>{asked=route.request().url();return route.fulfill({json:{file:{href:'https://drive.google.com/file/d/fictional-id/view',inDrive:true},
    rows:[{txnDate:month+'-03',description:'超市',memo:'',amount:-1500,cardPayment:false},{txnDate:month+'-05',description:'繳款',memo:'',amount:300,cardPayment:true}]}});});
  await page.goto('/');
  await page.getByRole('button',{name:'帳單',exact:true}).click();
  await page.locator('#month-checklist').getByRole('button',{name:'乙信用卡',exact:true}).click();
  const editor=page.getByRole('region',{name:'修改帳單'});
  await expect(editor.getByRole('link',{name:'在 Google Drive 開啟 PDF'})).toHaveAttribute('href','https://drive.google.com/file/d/fictional-id/view');
  await editor.getByText('查看 2 筆明細').click();
  await expect(editor.getByRole('row').filter({hasText:'超市'})).toContainText('NT$ 1,500');
  expect(decodeURIComponent(asked)).toContain(`title=乙信用卡&month=${month}`);
});

test('a cash purchase is recorded under one-off spending with where the cash came from', async ({ page }) => {
  // Fictional figures; the cash entries are mocked so the test touches no database.
  let items:Record<string,unknown>[]=[];
  const months=[{month:'2026-04',salary:50000,otherIncome:0,investIncome:0,onetimeIncome:0,dailySpend:20000,oneoffSpend:0,invested:0,complete:true}];
  await page.route('**/api/cashflow',route=>route.fulfill({json:{available:true,months,oneoff:[],cashIncome:[],cashSpend:items}}));
  const posted:unknown[]=[];
  await page.route('**/api/cash-spend**',async route=>{
    const body=route.request().postDataJSON(); posted.push(body);
    items=[{id:'00000000-0000-4000-8000-000000000003',...body},...items]; return route.fulfill({json:{id:'x'}});
  });
  await page.goto('/');
  const editor=page.locator('details.cash-income').filter({hasText:'現金大額支出'});
  await editor.locator('summary').click();
  await editor.getByLabel('月份').fill('2026-04');
  await editor.getByLabel('項目').fill('二手家具');
  await editor.getByLabel('金額').fill('5000');
  await editor.getByLabel('錢從哪來').selectOption('cash');
  await editor.getByRole('button',{name:'新增'}).click();
  await expect(editor.getByRole('status')).toHaveText('已記下這筆現金支出。');
  expect(posted).toEqual([{month:'2026-04',label:'二手家具',amount:5000,fromBank:false}]);
  await expect(editor.locator('summary')).toHaveText('現金大額支出（1 筆）');
  await expect(editor.locator('li')).toContainText('（未經銀行）');
});

test('large cash withdrawals on a bank statement can be named as a purchase when importing', async ({ page }) => {
  // Fictional statement: two large ATM withdrawals, a transfer and a small withdrawal.
  const rows=[['2026-12-05','現金提 ATM',-20000],['2026-12-05','現金提 ATM',-20000],['2026-12-09','跨行轉 行動網',-50000],['2026-12-20','現金提 ATM',-2000]];
  const item={id:'00000000-0000-4000-8000-000000000011',name:'甲銀行_2026年12月_綜合對帳單.pdf',status:'parsed',createdAt:'2027-01-03 07:30',retryable:true,checks:[],
    statement:{bank:'甲銀行',statementType:'account',statementMonth:'2026-12',accounts:[],rows:rows.map(([txnDate,description,amount])=>({account:'',txnDate,description,memo:'',amount,currency:'TWD',cardPayment:false}))}};
  const sent:Record<string,unknown>[]=[];
  await page.route('**/api/imports',route=>route.fulfill({json:{available:true,items:sent.length?[]:[item]}}));
  await page.route('**/api/imports/*',async route=>{sent.push(route.request().postDataJSON());await route.fulfill({json:{available:true,items:[]}});});
  await page.goto('/');
  const ask=page.getByRole('region',{name:'大額提款用途'});
  await expect(ask.locator('li')).toHaveCount(2);
  const first=ask.getByRole('group',{name:/^12\/05 現金提 ATM/}).first();
  const second=ask.getByRole('group',{name:/^12\/05 現金提 ATM/}).nth(1);
  await first.getByRole('button',{name:'買了大東西'}).click();
  await page.getByRole('button',{name:'匯入',exact:true}).click();
  await expect(ask.getByRole('alert')).toContainText('請填寫買了什麼');
  expect(sent).toEqual([]);
  await first.getByRole('textbox').fill('手機');
  await second.getByRole('button',{name:'買了大東西'}).click();
  await second.getByRole('textbox').fill('手機');
  await page.getByRole('button',{name:'匯入',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'已匯入'})).toContainText('並記下 1 筆現金大額支出');
  expect(sent).toEqual([{action:'import',purchases:[{month:'2026-12',label:'手機',amount:40000}]}]);
});
