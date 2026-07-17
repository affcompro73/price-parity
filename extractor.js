/**
 * Price Parity — shared price-extraction engine.
 * Works on a raw HTML string, so the SAME parser runs on both:
 *   - the page you see (content script passes document HTML)
 *   - the clean anonymous fetch (service worker passes response HTML)
 * Same parser on both sides = apples-to-apples comparison.
 *
 * Plain script (no modules) so it loads via importScripts() in the
 * MV3 service worker AND as a content script.
 */
const PriceExtractor = (() => {
  // ---------- number normalization ----------
  // Handles "1,299.99", "1.299,99", "1 299,99", "$1299", "USD 1299.00"
  function normalizeNumber(raw) {
    if (raw == null) return null;
    let s = String(raw).trim();
    s = s.replace(/[^\d.,\s]/g, "").replace(/\s+/g, "");
    if (!s) return null;

    const lastComma = s.lastIndexOf(",");
    const lastDot = s.lastIndexOf(".");

    if (lastComma !== -1 && lastDot !== -1) {
      // Both present: the later one is the decimal separator
      if (lastComma > lastDot) {
        s = s.replace(/\./g, "").replace(",", ".");
      } else {
        s = s.replace(/,/g, "");
      }
    } else if (lastComma !== -1) {
      const after = s.length - lastComma - 1;
      // "1,299" -> thousands; "12,99" -> decimal
      s = after === 3 && s.length > 4 ? s.replace(/,/g, "") : s.replace(",", ".");
    }
    const n = parseFloat(s);
    return Number.isFinite(n) && n > 0 && n < 10000000 ? n : null;
  }

  function detectCurrency(raw) {
    if (raw == null) return null;
    const s = String(raw);
    const iso = s.match(/\b(USD|EUR|GBP|CAD|AUD|JPY|MXN|INR|BRL|CHF|SEK|NOK|DKK|PLN|NZD)\b/i);
    if (iso) return iso[1].toUpperCase();
    if (s.includes("$")) return "USD";
    if (s.includes("€")) return "EUR";
    if (s.includes("£")) return "GBP";
    if (s.includes("¥")) return "JPY";
    if (s.includes("₹")) return "INR";
    return null;
  }

  // ---------- JSON-LD (schema.org Product/Offer) ----------
  function jsonLdBlocks(html) {
    const blocks = [];
    const re = /<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
      try {
        blocks.push(JSON.parse(m[1].trim()));
      } catch (_) { /* malformed JSON-LD is common; skip */ }
    }
    return blocks;
  }

  function walkForOffer(node, depth) {
    if (!node || depth > 8) return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = walkForOffer(item, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    if (typeof node !== "object") return null;

    const type = String(node["@type"] || "").toLowerCase();

    if (type.includes("offer") || node.price != null || node.lowPrice != null) {
      const price = normalizeNumber(node.price ?? node.lowPrice ?? node.highPrice);
      if (price != null) {
        return {
          price,
          currency: node.priceCurrency || detectCurrency(node.price) || null
        };
      }
    }
    // Recurse into likely containers first, then everything else
    const priorityKeys = ["offers", "@graph", "mainEntity", "itemListElement", "item", "hasVariant"];
    for (const k of priorityKeys) {
      if (node[k] != null) {
        const hit = walkForOffer(node[k], depth + 1);
        if (hit) return hit;
      }
    }
    for (const k of Object.keys(node)) {
      if (priorityKeys.includes(k)) continue;
      if (typeof node[k] === "object" && node[k] !== null) {
        const hit = walkForOffer(node[k], depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  }

  function fromJsonLd(html) {
    for (const block of jsonLdBlocks(html)) {
      const hit = walkForOffer(block, 0);
      if (hit) return { ...hit, source: "json-ld", confidence: "high" };
    }
    return null;
  }

  // ---------- meta tags (OpenGraph / product / itemprop) ----------
  function metaContent(html, patterns) {
    for (const p of patterns) {
      // property/name/itemprop before content, and content-first order too
      const re1 = new RegExp(
        `<meta[^>]*(?:property|name|itemprop)\\s*=\\s*["']${p}["'][^>]*content\\s*=\\s*["']([^"']+)["']`, "i");
      const re2 = new RegExp(
        `<meta[^>]*content\\s*=\\s*["']([^"']+)["'][^>]*(?:property|name|itemprop)\\s*=\\s*["']${p}["']`, "i");
      const m = html.match(re1) || html.match(re2);
      if (m) return m[1];
    }
    return null;
  }

  function fromMeta(html) {
    const rawPrice = metaContent(html, [
      "og:price:amount", "product:price:amount", "product:price\\.amount",
      "twitter:data1", "price"
    ]);
    const price = normalizeNumber(rawPrice);
    if (price == null) return null;
    const currency = metaContent(html, [
      "og:price:currency", "product:price:currency", "priceCurrency"
    ]) || detectCurrency(rawPrice);
    return { price, currency, source: "meta-tag", confidence: "high" };
  }

  // ---------- itemprop="price" on non-meta elements ----------
  function fromItemprop(html) {
    const m = html.match(/itemprop\s*=\s*["']price["'][^>]*content\s*=\s*["']([^"']+)["']/i)
      || html.match(/content\s*=\s*["']([^"']+)["'][^>]*itemprop\s*=\s*["']price["']/i);
    if (!m) return null;
    const price = normalizeNumber(m[1]);
    if (price == null) return null;
    return { price, currency: detectCurrency(m[1]), source: "itemprop", confidence: "medium" };
  }

  // ---------- last-resort JSON blobs in inline scripts ----------
  function fromInlineJson(html) {
    const patterns = [
      /"price"\s*:\s*"?(\d[\d.,]*)"?/i,
      /"current_price"\s*:\s*"?(\d[\d.,]*)"?/i,
      /"salePrice"\s*:\s*"?(\d[\d.,]*)"?/i,
      /"offerPrice"\s*:\s*"?(\d[\d.,]*)"?/i
    ];
    for (const re of patterns) {
      const m = html.match(re);
      if (m) {
        const price = normalizeNumber(m[1]);
        if (price != null) {
          return { price, currency: detectCurrency(html.slice(Math.max(0, m.index - 80), m.index + 80)), source: "inline-json", confidence: "low" };
        }
      }
    }
    return null;
  }

  /**
   * Extract the most trustworthy price from an HTML string.
   * @returns {{price:number, currency:string|null, source:string, confidence:string}|null}
   */
  function extract(html) {
    if (!html || typeof html !== "string") return null;
    return fromJsonLd(html) || fromMeta(html) || fromItemprop(html) || fromInlineJson(html);
  }

  return { extract, normalizeNumber, detectCurrency };
})();

// Make available to the MV3 service worker (importScripts) and content scripts alike.
if (typeof self !== "undefined") self.PriceExtractor = PriceExtractor;
