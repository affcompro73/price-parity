# Price Parity — Algorithmic Pricing Detector

A Chrome extension (Manifest V3) that catches personalized pricing in the act: it compares the price a site shows **you** against the price it shows a **cookie-less anonymous shopper**, side by side.

## How it works

1. **Content script** reads the price you're being shown — first via structured data (JSON-LD / OpenGraph / microdata) in the rendered page, then via visible-price selectors for major platforms (Amazon, Walmart, Target, Best Buy, Shopify themes).
2. **Service worker** re-fetches the exact same URL with `credentials: "omit"` and `cache: "no-store"` — no cookies, no login, no cached personalized copy — and runs the *same* extraction engine on the response.
3. **Popup** shows both prices, a verdict, and tactical advice (e.g., "buy from incognito"). Checks are logged locally (`chrome.storage.local`, last 50) — nothing leaves your machine.

## Install (unpacked)

1. Open `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** → select this `price-parity` folder
4. Visit any product page → click the extension icon → **Check this page's price**

## v1.1 features

### 🛡️ Tracking-signal shield (on by default, toggle in popup)
Uses `declarativeNetRequest` (rules run in-browser; no webRequest spying, no performance hit):

- **Blocks 35+ data-broker & ad-tech identity domains** (Criteo, LiveRamp, BlueKai/Oracle, Tapad, Demdex/Adobe, TradeDesk, ID5, and more) — the pipes that feed "what is this shopper worth" profiles.
- **Strips tracking parameters** from the links you click (`utm_*`, `gclid`, `fbclid`, `msclkid`, affiliate click IDs, email-campaign IDs) so retailers can't tie your visit to an ad profile.
- **Removes the Referer header on third-party requests** so trackers don't learn which product pages you browse.
- **Sends the Global Privacy Control signal (`Sec-GPC: 1`)** — legally binding opt-out of data sale in California (CCPA/CPRA), Colorado, and other states.

### 📈 Price history + hike alerts
- Every product page you visit gets its price logged **locally on your device** (last 30 points per product, 200 products, LRU-evicted — nothing leaves your machine).
- If a product's price **rose ≥2% since your last visit**, a banner warns you on the page (a classic dynamic-pricing move against returning shoppers). Drops ≥2% get a "good time to buy" banner.
- The popup shows the product's low/high/trend and recent price points.

## Honest limitations (read this)

- **IP-based pricing is not stripped.** Both requests leave your machine, so region/ISP-level pricing looks identical on both sides. Beating that requires a proxy or VPN — a v2 feature, not silently faked here.
- **JS-rendered prices**: some SPAs only inject the price client-side, so the anonymous raw-HTML copy has no price. The extension says "can't verify" rather than inventing a number.
- **Fingerprinting**: a sophisticated server can still cluster you by TLS/HTTP fingerprint. Cookie stripping defeats the most common (account/history-based) personalization, not all of it.
- **Bot walls**: some sites 403 anonymous fetches. That's reported as-is.
- **Shield tradeoffs**: blocking broker domains can rarely break embedded widgets; the Referer removal is third-party-only to avoid breaking logins. Toggle the shield off per-session if a site misbehaves.

## Roadmap (v2 candidates)

- Known dynamic-pricing site database with per-site tactics
- Crowdsourced anonymous price comparison across users (requires a backend)
- Proxy-based region check to expose IP/geo pricing

## Files

| File | Role |
|---|---|
| `manifest.json` | MV3 config |
| `extractor.js` | Shared price-extraction engine (JSON-LD → meta → microdata → inline JSON) |
| `content.js` | Reads YOUR price from the live page + passive price logging + hike banners |
| `background.js` | Clean anonymous fetch, verdict, per-product history, shield control |
| `rules.json` | declarativeNetRequest shield rules |
| `popup.html/css/js` | UI |
