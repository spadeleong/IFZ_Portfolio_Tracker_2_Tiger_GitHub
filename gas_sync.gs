// =========================================================================
// Google Apps Script (GAS) 雲端同步後端代碼（選配：實現手機與電腦跨裝置同步）
// 部署步驟：
// 1. 打開你的 Google 試算表 -> 擴充功能 -> Apps Script
// 2. 貼上以下代碼並儲存
// 3. 點擊右上角「部署」->「新增部署作業」-> 類型選「網頁應用程式」
// 4. 執行身分選「我」，誰可以存取選「所有人 (Anyone)」-> 部署並複製 Web App URL
// 5. 將該 URL 貼入網頁版右上角「☁️ 雲端 / 備份」即可雙向同步！
// =========================================================================

const PROP_KEY = "IFZ_PORTFOLIO_2_TIGER_BACKUP";

function doGet(e) {
  const raw = PropertiesService.getScriptProperties().getProperty(PROP_KEY);
  const output = raw ? raw : JSON.stringify({ error: "No backup found" });
  return ContentService.createTextOutput(output).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  try {
    const body = e.postData.contents;
    JSON.parse(body);
    PropertiesService.getScriptProperties().setProperty(PROP_KEY, body);
    return ContentService.createTextOutput(JSON.stringify({ status: "ok" })).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ status: "error", message: err.toString() })).setMimeType(ContentService.MimeType.JSON);
  }
}
