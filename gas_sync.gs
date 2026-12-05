// =========================================================================
// Google Apps Script (GAS) 雲端同步 + 自動更新現價後端代碼
// =========================================================================

const PROP_KEY = "IFZ_PORTFOLIO_2_TIGER_BACKUP";
const QUOTES_CACHE_KEY = "IFZ_PORTFOLIO_2_LATEST_QUOTES";

// 可選：如果你想順便寫入 Google 試算表某個分頁，填寫分頁名稱；唔需要就留空 ""
const TARGET_SHEET_NAME = "";

function doGet(e) {
  const action = e && e.parameter && e.parameter.action ? String(e.parameter.action) : "";

  // 1. 查詢最新抓取嘅現價字典
  if (action === "quotes") {
    const quotesRaw = PropertiesService.getScriptProperties().getProperty(QUOTES_CACHE_KEY);
    const quotesOutput = quotesRaw ? quotesRaw : JSON.stringify({ updatedAt: null, prices: {} });
    return ContentService.createTextOutput(quotesOutput).setMimeType(ContentService.MimeType.JSON);
  }

  // 2. 立即觸發一次現價更新並回傳最新備份
  if (action === "refresh") {
    const result = updatePricesInBackup();
    return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
  }

  // 3. 預設：讀取雲端備份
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

/**
 * 將持倉 Ticker 轉成 Yahoo Finance 符號：
 * - 已經帶 "." 或 "^" 或 "=" 嘅符號原樣保留
 * - 純數字（例如 "2388" 或 "939"）視為港股，補 4 位數前導零再加 ".HK"
 * - 其餘（美股 / ETF）直接轉大寫
 */
function toYahooSymbol(rawTicker) {
  if (!rawTicker) return "";
  const clean = String(rawTicker).trim().toUpperCase();
  if (!clean) return "";
  if (clean.includes(".") || clean.startsWith("^") || clean.startsWith("=")) {
    return clean;
  }
  if (/^\d+$/.test(clean)) {
    return clean.padStart(4, "0") + ".HK";
  }
  return clean;
}

/**
 * 批次抓取多個 Ticker 嘅現價（回傳 { [原始Ticker]: 價格數字 }）
 */
function fetchLatestPrices(rawTickers) {
  const uniqueRaw = [...new Set(rawTickers.map(t => String(t || "").trim()).filter(Boolean))];
  const symbolToRawList = {};

  uniqueRaw.forEach(raw => {
    const sym = toYahooSymbol(raw);
    if (!sym) return;
    if (!symbolToRawList[sym]) symbolToRawList[sym] = [];
    symbolToRawList[sym].push(raw);
  });

  const symbols = Object.keys(symbolToRawList);
  const priceMap = {};
  if (symbols.length === 0) return priceMap;

  // 每批最多 20 個符號，避免單次請求過大
  const chunkSize = 20;
  for (let i = 0; i < symbols.length; i += chunkSize) {
    const chunk = symbols.slice(i, i + chunkSize);
    const url = "https://query1.finance.yahoo.com/v7/finance/quote?symbols=" + encodeURIComponent(chunk.join(","));

    try {
      const resp = UrlFetchApp.fetch(url, {
        muteHttpExceptions: true,
        headers: {
          "User-Agent": "Mozilla/5.0"
        }
      });

      if (resp.getResponseCode() === 200) {
        const json = JSON.parse(resp.getContentText());
        const results = (json && json.quoteResponse && json.quoteResponse.result) || [];
        results.forEach(item => {
          const sym = (item.symbol || "").toUpperCase();
          const price = Number(item.regularMarketPrice);
          if (sym && !isNaN(price) && price > 0 && symbolToRawList[sym]) {
            symbolToRawList[sym].forEach(rawKey => {
              priceMap[rawKey] = price;
            });
          }
        });
      }
    } catch (err) {
      Logger.log("fetchLatestPrices error for chunk " + chunk.join(",") + ": " + err);
    }
  }

  return priceMap;
}

/**
 * 自動從備份 JSON 入面搵出 Ticker 並更新現價
 * 支援常見結構：陣列（positions / holdings / items）或物件字典（positions / holdings）
 */
function updatePricesInBackup() {
  const rawBackup = PropertiesService.getScriptProperties().getProperty(PROP_KEY);
  if (!rawBackup) {
    return { status: "skipped", reason: "No backup found in ScriptProperties" };
  }

  const data = JSON.parse(rawBackup);
  const collectedTickers = [];

  // 遞歸掃描物件 / 陣列，搵出包含 ticker / symbol 同價格欄位嘅項目
  function collectAndUpdate(node, priceMap) {
    if (!node || typeof node !== "object") return;

    if (Array.isArray(node)) {
      node.forEach(item => collectAndUpdate(item, priceMap));
      return;
    }

    const tickerVal = node.ticker || node.symbol || node.code;
    const hasPriceField =
      Object.prototype.hasOwnProperty.call(node, "currentPrice") ||
      Object.prototype.hasOwnProperty.call(node, "marketPrice") ||
      Object.prototype.hasOwnProperty.call(node, "price") ||
      Object.prototype.hasOwnProperty.call(node, "lastPrice");

    if (typeof tickerVal === "string" && tickerVal.trim() && hasPriceField) {
      const t = tickerVal.trim();
      if (!priceMap) {
        collectedTickers.push(t);
      } else if (priceMap[t] !== undefined) {
        const newPrice = priceMap[t];
        if (Object.prototype.hasOwnProperty.call(node, "currentPrice")) node.currentPrice = newPrice;
        if (Object.prototype.hasOwnProperty.call(node, "marketPrice")) node.marketPrice = newPrice;
        if (Object.prototype.hasOwnProperty.call(node, "price")) node.price = newPrice;
        if (Object.prototype.hasOwnProperty.call(node, "lastPrice")) node.lastPrice = newPrice;

        // 若有股數 (shares / quantity / qty)，順便重計市值 (marketValue)
        const qty = Number(node.shares ?? node.quantity ?? node.qty);
        if (!isNaN(qty) && qty > 0 && Object.prototype.hasOwnProperty.call(node, "marketValue")) {
          node.marketValue = Number((qty * newPrice).toFixed(2));
        }
      }
    }

    Object.keys(node).forEach(k => {
      collectAndUpdate(node[k], priceMap);
    });
  }

  // 第一步：收集所有 Ticker
  collectAndUpdate(data, null);
  if (collectedTickers.length === 0) {
    return { status: "skipped", reason: "No ticker items found in backup JSON" };
  }

  // 第二步：抓最新價
  const priceMap = fetchLatestPrices(collectedTickers);
  const updatedCount = Object.keys(priceMap).length;
  if (updatedCount === 0) {
    return { status: "error", reason: "Failed to fetch any valid price" };
  }

  // 第三步：寫回 JSON 並儲存
  collectAndUpdate(data, priceMap);
  data.priceUpdatedAt = new Date().toISOString();

  PropertiesService.getScriptProperties().setProperty(PROP_KEY, JSON.stringify(data));
  PropertiesService.getScriptProperties().setProperty(
    QUOTES_CACHE_KEY,
    JSON.stringify({ updatedAt: data.priceUpdatedAt, prices: priceMap })
  );

  // 第四步（選配）：同步更新指定 Google 試算表工作表
  if (TARGET_SHEET_NAME) {
    syncPricesToSheet(TARGET_SHEET_NAME, priceMap);
  }

  return {
    status: "ok",
    updatedCount: updatedCount,
    updatedAt: data.priceUpdatedAt,
    prices: priceMap
  };
}

/**
 * 選配：如果試算表第一欄係 Ticker、某欄係現價，可按需要調整欄號
 */
function syncPricesToSheet(sheetName, priceMap) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) return;
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) return;

  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return;

  const range = sheet.getRange(2, 1, lastRow - 1, 2); // A
