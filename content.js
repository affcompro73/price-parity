/**
 * Price Parity — content script.
 * Reads the price YOU are being shown. Runs the shared HTML extractor on the
 * live (post-JavaScript) DOM, then falls back to visible-element selectors,
 * which catches SPA sites where the price only exists after rendering.
 */
(() => {
  // Visible-price selectors for common retail platforms (fallback path)
  const PRICE_SELECTORS = [
    // Amazon
    "span.a-price .a-offscreen",
    "#priceblock_ourprice", "#priceblock_dealprice", "#corePrice_feature_div .a-offscreen",
    // Walmart
    "[itemprop='price']", "[data-testid='price-wrap'] span",
    // Target
    "[data-test='product-price']",
    // Best Buy
    "[data-testid='customer-price'] span",
    // Shopify & generic themes
    ".price__current", ".price-item--sale", ".price-item--regular",
    ".product-price", ".product__price", ".current-price",
    // Generic
    "[data-price]", ".price .amount", ".sales-price", ".offer-price", ".price"
  ];

  function fromVisibleElements() {
    for (const sel of PRICE_SELECTORS) {
      let els;
      try { els = document.querySelectorAll(sel); } catch { continue; }
      for (const el of els) {
        const text = el.getAttribute("content") || el.getAttribute("data-price") || el.textContent;
        if (!text || !/\d/.test(text)) continue;
        const price = PriceExtractor.normalizeNumber(text);
        if (price != null) {
          return {
            price,
            currency: PriceExtractor.detectCurrency(text),
            source: `dom:${sel}`,
            confidence: "medium"
          };
        }
      }
    }
    return null;
  }

  function getPagePrice() {
    // 1) Same structured-data extractor the anonymous check uses (fair comparison)
    const html = document.documentElement.outerHTML;
    const structured = PriceExtractor.extract(html);
    if (structured && structured.confidence !== "low") return structured;
    // 2) Fall back to what's visibly rendered on screen
    return fromVisibleElements() || structured; // low-confidence structured beats nothing
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === "GET_PAGE_PRICE") {
      sendResponse({
        ok: true,
        url: location.href,
        title: document.title,
        userResult: getPagePrice()
      });
    }
    return false;
  });

  // ---------- passive price logging + hike alerts ----------
  function fmtPrice(price, currency) {
    const symbols = { USD: "$", EUR: "€", GBP: "£", JPY: "¥", INR: "₹" };
    return (symbols[currency] || "$") + price.toFixed(2);
  }

  function showBanner(res, current) {
    if (document.getElementById("pp-alert-banner")) return;
    const up = res.change === "up";
    const banner = document.createElement("div");
    banner.id = "pp-alert-banner";
    banner.style.cssText = [
      "position:fixed", "top:0", "left:0", "right:0", "z-index:2147483647",
      "display:flex", "align-items:center", "justify-content:center", "gap:12px",
      "padding:10px 44px 10px 16px",
      "font:13px/1.4 -apple-system,'Segoe UI',Roboto,sans-serif",
      up ? "background:#3a1420" : "background:#10321f",
      up ? "color:#ff8fa3" : "color:#7fe0a7",
      "box-shadow:0 2px 12px rgba(0,0,0,.4)"
    ].join(";");

    const msg = document.createElement("span");
    const when = res.lastTime ? new Date(res.lastTime).toLocaleDateString() : "your last visit";
    msg.textContent = up
      ? `⚖️ Price Parity: this product is UP ${res.pct}% since ${when} (was ${fmtPrice(res.lastPrice, current.currency)}, now ${fmtPrice(current.price, current.currency)}). Consider waiting or checking incognito.`
      : `⚖️ Price Parity: this product DROPPED ${Math.abs(res.pct)}% since ${when} (was ${fmtPrice(res.lastPrice, current.currency)}, now ${fmtPrice(current.price, current.currency)}). Good time to buy.`;

    const close = document.createElement("button");
    close.textContent = "✕";
    close.setAttribute("aria-label", "Dismiss");
    close.style.cssText = "position:absolute;right:10px;top:50%;transform:translateY(-50%);background:none;border:0;color:inherit;font-size:14px;cursor:pointer;padding:4px 8px";
    close.addEventListener("click", () => banner.remove());

    banner.append(msg, close);
    document.documentElement.appendChild(banner);
    setTimeout(() => banner.remove(), 20000);
  }

  let logged = false;
  function passiveLog() {
    if (logged) return;
    logged = true;
    const r = getPagePrice();
    if (!r || r.confidence === "low") return; // don't pollute history with guesses
    try {
      chrome.runtime.sendMessage(
        { type: "LOG_PRICE", url: location.href, title: document.title, price: r.price, currency: r.currency },
        (res) => {
          if (chrome.runtime.lastError || !res || !res.change) return;
          showBanner(res, r);
        }
      );
    } catch (_) { /* extension reloaded mid-page; ignore */ }
  }

  // Wait for SPAs to render the real price before logging
  if (document.readyState === "complete") setTimeout(passiveLog, 2500);
  else window.addEventListener("load", () => setTimeout(passiveLog, 2500));
})();
