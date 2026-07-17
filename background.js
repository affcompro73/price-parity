/**
 * Price Parity — service worker.
 * Fetches the SAME product URL with zero cookies / zero credentials,
 * i.e. what the site serves a stranger, and extracts that price.
 *
 * Honest limitations (shown to users in the popup too):
 *  - Same IP: IP-based pricing (region/ISP) is NOT stripped. Beating that needs a proxy/VPN.
 *  - Same TLS/HTTP fingerprint: a determined server can still cluster you.
 *  - Client-rendered prices (some SPAs) won't appear in raw HTML — we report
 *    "couldn't verify" instead of guessing.
 */
importScripts("extractor.js");

const HISTORY_KEY = "pp_history";
const HISTORY_MAX = 50;
const PRODUCTS_KEY = "pp_products";
const PRODUCTS_MAX = 200;
const ENTRIES_MAX = 30;
const SHIELD_KEY = "pp_shield_enabled";

// ---------- tracking-signal shield ----------
async function syncShield() {
  const data = await chrome.storage.local.get(SHIELD_KEY);
  const enabled = data[SHIELD_KEY] !== false; // default ON
  try {
    await chrome.declarativeNetRequest.updateEnabledRulesets(
      enabled
        ? { enableRulesetIds: ["shield_rules"] }
        : { disableRulesetIds: ["shield_rules"] }
    );
  } catch (e) { /* ruleset already in desired state */ }
  return enabled;
}
chrome.runtime.onInstalled.addListener(syncShield);
chrome.runtime.onStartup.addListener(syncShield);

// ---------- per-product price history ----------
function productKey(url) {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/+$/, "");
  } catch { return url; }
}

async function logPrice({ url, title, price, currency }) {
  const key = productKey(url);
  const data = await chrome.storage.local.get(PRODUCTS_KEY);
  const products = data[PRODUCTS_KEY] || {};
  const rec = products[key] || { entries: [] };
  const last = rec.entries[rec.entries.length - 1] || null;

  let change = null, pct = 0;
  if (last && last.price > 0 && price > 0) {
    pct = +(((price - last.price) / last.price) * 100).toFixed(1);
    if (pct >= 2) change = "up";
    else if (pct <= -2) change = "down";
  }

  const now = Date.now();
  // Store a new point only when the price actually moved, or the last one is stale (>24h)
  if (!last || last.price !== price || now - last.t > 24 * 3600 * 1000) {
    rec.entries.push({ t: now, price });
    if (rec.entries.length > ENTRIES_MAX) rec.entries = rec.entries.slice(-ENTRIES_MAX);
  }
  rec.title = title || rec.title || key;
  rec.currency = currency || rec.currency || null;
  rec.lastSeen = now;
  products[key] = rec;

  // LRU eviction to keep storage bounded
  const keys = Object.keys(products);
  if (keys.length > PRODUCTS_MAX) {
    keys.sort((a, b) => (products[a].lastSeen || 0) - (products[b].lastSeen || 0));
    for (const k of keys.slice(0, keys.length - PRODUCTS_MAX)) delete products[k];
  }

  await chrome.storage.local.set({ [PRODUCTS_KEY]: products });
  return {
    change, pct,
    lastPrice: last ? last.price : null,
    lastTime: last ? last.t : null,
    points: rec.entries.length
  };
}

async function getProductHistory(url) {
  const data = await chrome.storage.local.get(PRODUCTS_KEY);
  const products = data[PRODUCTS_KEY] || {};
  return products[productKey(url)] || null;
}

async function cleanFetch(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(url, {
      method: "GET",
      credentials: "omit",      // strip cookies + auth — the core of the clean check
      cache: "no-store",        // never reuse your cached (personalized) copy
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9"
      }
    });
    if (!res.ok) return { error: `Site returned HTTP ${res.status} for the anonymous request.` };
    const html = await res.text();
    return { html };
  } catch (e) {
    return {
      error: e.name === "AbortError"
        ? "Anonymous request timed out (15s)."
        : `Anonymous request failed: ${e.message}`
    };
  } finally {
    clearTimeout(timer);
  }
}

async function saveHistory(entry) {
  const data = await chrome.storage.local.get(HISTORY_KEY);
  const history = data[HISTORY_KEY] || [];
  history.unshift(entry);
  await chrome.storage.local.set({ [HISTORY_KEY]: history.slice(0, HISTORY_MAX) });
}

function buildVerdict(userResult, anonResult) {
  if (!userResult && !anonResult) {
    return { code: "no_price", text: "Couldn't find a price on this page from either view." };
  }
  if (!userResult) {
    return { code: "no_user_price", text: "Couldn't read the price you're being shown (page may render it unusually)." };
  }
  if (!anonResult) {
    return {
      code: "no_anon_price",
      text: "Got your price, but the anonymous copy doesn't expose a price in its raw HTML (likely rendered by JavaScript). Can't verify this one."
    };
  }
  const diff = +(userResult.price - anonResult.price).toFixed(2);
  const pct = anonResult.price > 0 ? +((diff / anonResult.price) * 100).toFixed(1) : 0;

  // Tolerance: sub-1% deltas are usually rounding/currency noise, not discrimination
  if (Math.abs(pct) < 1 || Math.abs(diff) < 0.02) {
    return { code: "same", diff: 0, pct: 0, text: "Same price either way — no personalization detected on this product right now." };
  }
  if (diff > 0) {
    return {
      code: "user_higher", diff, pct,
      text: `You're being shown a HIGHER price than an anonymous shopper — ${pct}% more. Try incognito mode, clearing this site's cookies, or logging out before you buy.`
    };
  }
  return {
    code: "user_lower", diff, pct,
    text: `Your price is ${Math.abs(pct)}% LOWER than the anonymous price — likely a member/returning-customer discount. Buy from this session.`
  };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "LOG_PRICE") {
    logPrice(msg).then(sendResponse);
    return true;
  }
  if (msg.type === "GET_PRODUCT_HISTORY") {
    getProductHistory(msg.url).then(sendResponse);
    return true;
  }
  if (msg.type === "GET_SHIELD") {
    chrome.storage.local.get(SHIELD_KEY).then((d) =>
      sendResponse({ enabled: d[SHIELD_KEY] !== false }));
    return true;
  }
  if (msg.type === "SET_SHIELD") {
    chrome.storage.local.set({ [SHIELD_KEY]: !!msg.enabled })
      .then(syncShield)
      .then((enabled) => sendResponse({ enabled }));
    return true;
  }
  if (msg.type !== "RUN_CHECK") return;

  (async () => {
    const { url, title, userResult } = msg;
    const fetched = await cleanFetch(url);
    const anonResult = fetched.html ? PriceExtractor.extract(fetched.html) : null;
    const verdict = buildVerdict(userResult, anonResult);

    const entry = {
      time: Date.now(),
      url,
      title: title || url,
      host: (() => { try { return new URL(url).hostname; } catch { return url; } })(),
      userPrice: userResult ? userResult.price : null,
      anonPrice: anonResult ? anonResult.price : null,
      currency: (userResult && userResult.currency) || (anonResult && anonResult.currency) || null,
      verdict: verdict.code,
      pct: verdict.pct ?? null
    };
    if (verdict.code === "same" || verdict.code === "user_higher" || verdict.code === "user_lower") {
      await saveHistory(entry);
    }

    sendResponse({
      ok: true,
      userResult,
      anonResult,
      verdict,
      fetchError: fetched.error || null,
      entry
    });
  })();

  return true; // async sendResponse
});
