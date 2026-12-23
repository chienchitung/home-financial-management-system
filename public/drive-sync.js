/**
 * 家用帳本：每天把 Google Drive 對帳單資料夾裡的新 PDF 傳給帳本。
 *
 * 設定（Apps Script 左側「專案設定」→「指令碼屬性」新增三項）：
 *   LEDGER_URL  帳本網址，例如 https://你的帳本.vercel.app
 *   LEDGER_KEY  在帳本「設定 → Google Drive 自動匯入」建立的同步金鑰
 *   FOLDER_ID   對帳單最上層資料夾的 ID（打開資料夾，網址 folders/ 後面那一串）。
 *               放最上層即可：底下的年份資料夾（2026、2027…）都會自動檢查，不用每年改。
 *
 * 第一次：上方選 setup 再按「執行」，依畫面允許權限。之後每天早上 7 點左右自動檢查；
 * 想立刻更新，選 syncStatements 按「執行」。子資料夾也會一併檢查（名稱含「證券」或「保險」的資料夾略過，
 * 證券對帳單目前不能自動匯入），已送過的檔案不會重複上傳。
 */
function syncStatements() {
  var props = PropertiesService.getScriptProperties();
  var url = (props.getProperty('LEDGER_URL') || '').trim().replace(/\/+$/, '');
  var key = (props.getProperty('LEDGER_KEY') || '').trim();
  var folderId = (props.getProperty('FOLDER_ID') || '').trim();
  if (!url || !key || !folderId) throw new Error('請先在「專案設定 → 指令碼屬性」填入 LEDGER_URL、LEDGER_KEY、FOLDER_ID。');
  var headers = { Authorization: 'Bearer ' + key };

  var files = [];
  collectPdfs_(DriveApp.getFolderById(folderId), files);
  var ask = UrlFetchApp.fetch(url + '/api/sync/files', {
    method: 'post', contentType: 'application/json', headers: headers, muteHttpExceptions: true,
    payload: JSON.stringify({ files: files.map(function (file) { return { id: file.getId(), name: file.getName() }; }) })
  });
  check_(ask);
  var answer = JSON.parse(ask.getContentText());
  var wanted = answer.upload || [];
  var archive = answer.archive || []; // earlier statements the ledger only keeps, without reading them
  var started = Date.now();

  var sent = 0, left = 0;
  files.forEach(function (file) {
    if (wanted.indexOf(file.getId()) < 0) return;
    // Apps Script stops a run after 6 minutes; leave the rest for the next run.
    if (Date.now() - started > 5 * 60 * 1000) { left++; return; }
    var kept = archive.indexOf(file.getId()) >= 0;
    if (sent > 0 && !kept) Utilities.sleep(8000); // pace uploads so the reading service is not rate-limited
    var response = UrlFetchApp.fetch(url + '/api/sync/files', {
      method: 'post', headers: headers, muteHttpExceptions: true,
      payload: { file: file.getBlob().setName(file.getName()), driveFileId: file.getId(), name: file.getName() }
    });
    if (response.getResponseCode() >= 300) console.warn(file.getName() + '：' + response.getContentText());
    else sent++;
  });

  check_(UrlFetchApp.fetch(url + '/api/sync/ping', { method: 'post', headers: headers, muteHttpExceptions: true }));
  console.log('檢查了 ' + files.length + ' 個 PDF，送出 ' + sent + ' 個檔案。到帳本「總覽」確認後就會匯入。'
    + (left ? '還有 ' + left + ' 個沒送完，再按一次「執行」或等明天自動繼續。' : ''));
}

/** Run once: asks for permission, creates the daily trigger and does a first check. */
function setup() {
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (trigger.getHandlerFunction() === 'syncStatements') ScriptApp.deleteTrigger(trigger);
  });
  ScriptApp.newTrigger('syncStatements').timeBased().everyDays(1).atHour(7).inTimezone('Asia/Taipei').create();
  syncStatements();
}

function collectPdfs_(folder, out) {
  var files = folder.getFilesByType(MimeType.PDF);
  while (files.hasNext()) out.push(files.next());
  var folders = folder.getFolders();
  while (folders.hasNext()) {
    var child = folders.next();
    if (!/(證券|保險)/.test(child.getName())) collectPdfs_(child, out);
  }
}

function check_(response) {
  if (response.getResponseCode() >= 300) throw new Error('帳本回應 ' + response.getResponseCode() + '：' + response.getContentText());
}
