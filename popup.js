/** Price Parity — popup logic. */
const $ = (id) => document.getElementById(id);
const states = ["state-idle", "state-loading", "state-result", "state-error"];

function showState(id) {
  for (const s of states) $(s).classList.toggle("hidden", s !== id);
}

function fmt(price, currency) {
  if (price == null) return "?";
  const symbols = { USD: "$", EUR: "€", GBP: "£", JPY: "¥", INR: "₹", CAD: "C$", AUD: "A$" };
  const sym = symbols[currency] || (currency ? currency + " " : "$");
  return sym + price.toFixed(2);
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function sendToTab(tabId, msg) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, msg, (res) => {
      if (chrome.runtime.lastError) resolve(null);
      else resolve(res);
    });
  });
}

async function runCheck() {
  showState("state-loading");

  const tab = await getActiveTab();
  if (!tab || !tab.url || !/^https?:/.test(tab.url)) {
    return fail("This only works on regular web pages (http/https).");
  }

  const page = await sendToTab(tab.id, { type: "GET_PAGE_PRICE" });
  if (!page) {
    return fail("Couldn't reach this page. Refresh the tab and try again (the extension loads into pages opened after install).");
  }

  const res = await chrome.runtime.sendMessage({
    type: "RUN_CHECK",
    url: page.url,
    title: page.title,
    userResult: page.userResult
  });

  if (!res || !res.ok) return fail("Check failed unexpectedly. Try again.");
  render(res);
}

function fail(msg) {
  $("error-msg").textContent = msg;
  showState("state-error");
}

function render(res) {
  const { userResult, anonResult, verdict, fetchError } = res;
  const currency = (userResult && userResult.currency) || (anonResult && anonResult.currency);

  $("user-price").textContent = userResult ? fmt(userResult.price, currency) : "?";
  $("anon-price").textContent = anonResult ? fmt(anonResult.price, currency) : "?";

  const v = $("verdict");
  v.textContent = verdict.text + (fetchError ? ` (${fetchError})` : "");
  v.className = "verdict " + (["same", "user_higher", "user_lower"].includes(verdict.code) ? verdict.code : "unknown");

  const bits = [];
  if (userResult) bits.push(`your price via ${userResult.source}`);
  if (anonResult) bits.push(`anonymous via ${anonResult.source}`);
  if (userResult && anonResult && userResult.source !== anonResult.source) {
    bits.push("different sources — treat small gaps with caution");
  }
  $("meta").textContent = bits.join(" · ");

  showState("state-result");
  loadHistory();
}

async function loadHistory() {
  const data = await chrome.storage.local.get("pp_history");
  const history = data.pp_history || [];
  const section = $("history-section");
  if (!history.length) { section.classList.add("hidden"); return; }

  const container = $("history");
  container.textContent = "";
  for (const h of history.slice(0, 8)) {
    const row = document.createElement("div");
    row.className = "hist-row";

    const host = document.createElement("span");
    host.className = "host";
    host.textContent = h.host;
    host.title = h.title;

    const delta = document.createElement("span");
    delta.className = "delta " + h.verdict;
    delta.textContent =
      h.verdict === "same" ? "= same" :
      h.verdict === "user_higher" ? `▲ +${h.pct}% on you` :
      `▼ ${Math.abs(h.pct)}% cheaper for you`;

    row.append(host, delta);
    container.appendChild(row);
  }
  section.classList.remove("hidden");
}

// ---------- tracking-signal shield toggle ----------
async function initShield() {
  const res = await chrome.runtime.sendMessage({ type: "GET_SHIELD" });
  setShieldUI(res && res.enabled !== false);
}

function setShieldUI(enabled) {
  $("shield-toggle").checked = enabled;
  const status = $("shield-status");
  status.textContent = enabled
    ? "Blocking 35+ data brokers · stripping tracking links · sending GPC opt-out"
    : "OFF — data brokers can see and profile your shopping";
  status.classList.toggle("off", !enabled);
}

$("shield-toggle").addEventListener("change", async (e) => {
  const res = await chrome.runtime.sendMessage({ type: "SET_SHIELD", enabled: e.target.checked });
  setShieldUI(res ? res.enabled : e.target.checked);
});

// ---------- this product's price history ----------
function relTime(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + "m ago";
  if (s < 86400) return Math.round(s / 3600) + "h ago";
  return Math.round(s / 86400) + "d ago";
}

async function loadProductHistory() {
  const tab = await getActiveTab();
  if (!tab || !tab.url || !/^https?:/.test(tab.url)) return;
  const rec = await chrome.runtime.sendMessage({ type: "GET_PRODUCT_HISTORY", url: tab.url });
  if (!rec || !rec.entries || rec.entries.length < 2) return;

  const prices = rec.entries.map((e) => e.price);
  const min = Math.min(...prices), max = Math.max(...prices);
  const first = rec.entries[0], last = rec.entries[rec.entries.length - 1];
  const trendPct = first.price > 0 ? +(((last.price - first.price) / first.price) * 100).toFixed(1) : 0;

  const summary = $("product-history-summary");
  summary.textContent = "";
  const range = document.createElement("span");
  range.textContent = `Low ${fmt(min, rec.currency)} · High ${fmt(max, rec.currency)} · `;
  const trend = document.createElement("span");
  trend.className = trendPct > 0 ? "up" : trendPct < 0 ? "down" : "";
  trend.textContent = trendPct > 0 ? `▲ ${trendPct}% since first seen` :
    trendPct < 0 ? `▼ ${Math.abs(trendPct)}% since first seen` : "flat since first seen";
  summary.append(range, trend);

  const container = $("product-history");
  container.textContent = "";
  for (const e of rec.entries.slice(-5).reverse()) {
    const row = document.createElement("div");
    row.className = "ph-row";
    const p = document.createElement("span");
    p.className = "p";
    p.textContent = fmt(e.price, rec.currency);
    const t = document.createElement("span");
    t.textContent = relTime(e.t);
    row.append(p, t);
    container.appendChild(row);
  }
  $("product-history-section").classList.remove("hidden");
}

$("check-btn").addEventListener("click", runCheck);
$("recheck-btn").addEventListener("click", runCheck);
$("retry-btn").addEventListener("click", runCheck);
initShield();
loadProductHistory();
loadHistory();
