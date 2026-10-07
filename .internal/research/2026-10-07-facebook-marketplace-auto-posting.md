# Research: Auto-posting Premier products to Facebook Marketplace

> **Date:** 2026-10-07
> **Bead:** none (`bd` is not installed in this environment)
> **Status:** Complete. Answer: not possible through any official route; semi-automatic routes are viable.

## Summary

Meta offers no API, feed or partner program that would let Premier Appliance Solutions create Facebook Marketplace listings automatically.
- The only listing-ingestion program is for classified-ad sites in the EEA.
- The old Shop-to-Marketplace route needed on-platform checkout. WooCommerce never supported that checkout, and Meta shut it down in 2025.

Fully automatic posting would therefore mean a bot driving the owner's personal Facebook account. That breaks Meta's Terms and puts the account at risk.

Recommended path:
- **Primary:** a "Marketplace kit" in Premier that gives copy-ready text and photos, so posting takes about a minute per item.
- **Optional:** the Meta for WooCommerce plugin, for automatic catalog sync and paid ads that can show in Marketplace.

## How the evidence was gathered

This container's proxy blocks facebook.com, about.fb.com, developers.facebook.com and ebay.com. I tested this with curl, and both researchers hit the same block. GitHub is reachable.

Claims are tagged by how they were checked:
- **[verified]**: the source was fetched and checked directly.
- **[snippet]**: the text came from a web-search result for that URL. The live page could not be opened, so the wording may be trimmed, and confidence is lowered.

A blinded verifier stage was not run for [snippet] claims. It would have returned INCONCLUSIVE for each one, because the verifier can't fetch the page either.

## Key Findings

### 1. The Graph API has no way to create Marketplace listings

> **Confidence:** high. Checked directly in Meta's official SDK, and consistent with every other source.

- **SDK version:** Meta's official `facebook-python-business-sdk` targets `API_VERSION: v26.0` (`SDK_VERSION: v26.0.2`) [S1, verified].
- **`Page` object:** contains zero occurrences of "marketplace". Pages can create feed posts, photos and similar content, not listings [S1, verified].
- **Where Marketplace does appear:** only on `ProductCatalog`, as partner-program endpoints:
  - `/check_marketplace_partner_sellers_status`
  - `/marketplace_partner_sellers_details`
  - `/marketplace_partner_signals`
  - and similar [S1, verified].
- **Partner error types:** `ProductItem` carries errors such as `MARKETPLACE_PARTNER_SELLER_NOT_VALID`, `MARKETPLACE_PARTNER_NOT_LOCAL_ITEM` and `MARKETPLACE_PARTNER_LISTING_LIMIT_EXCEEDED` [S1, verified].
- **What that means:** catalog items can become Marketplace listings, but only for sellers Meta has enrolled as Marketplace partners.

### 2. The Marketplace partner program is closed to a retailer like Premier

> **Confidence:** medium. Several official Meta pages agree, but only as snippets.

- **Who qualifies:** "you must be an online classified ad service … with available consumer-to-consumer listings in a European Economic Area country" [S2, snippet].
- **Legal basis:** separate Marketplace Integration Terms, which apply to EEA "OCAS Partners" [S3, snippet].
- **Why it exists:** Meta created it in response to the European Commission's November 2024 Marketplace ruling [S4, snippet].
- **US exceptions:** eBay and Poshmark inventory appears through deals Meta negotiated with those companies, not through a program a retailer can apply to [S5, snippet].
- **Older category feeds are gone:**
  - Vehicle and rental partner catalog feeds ended 2021-09-13 [S6, snippet].
  - Vehicle and home listings from business Pages ended 2023-01-30 [S7, secondary].

### 3. Syncing WooCommerce to Meta creates a catalog, not Marketplace listings

> **Confidence:** medium-high. The plugin facts were checked directly; the Meta timeline comes from snippets and several secondary sources.

**The plugin.** It is now **Meta for WooCommerce**, an official Meta plugin and actively maintained.
- Latest release is 3.7.7, dated 2026-09-22 [S8, verified].
- It installs the Pixel and Conversions API, uploads the catalog and enables dynamic ads [S8, verified].

**Why 3.7.7 matters for Premier.** Before 3.7.7, products created through the WooCommerce REST API reached Meta only through the daily feed. 3.7.7 adds immediate sync: "Fix - Sync products to Meta catalog on WooCommerce REST API saves" [S9, verified]. Premier publishes through the REST API, so it needs 3.7.7 or later.

**Shops were removed from the plugin:**
- "Remove mentions of shops" (3.1.5, 2023) [S9, verified].
- "Removed sell on Instagram" (3.3.2, 2025) [S9, verified].

**Why catalog products don't reach Marketplace:**
- **Meta's condition:** the "About Shops" page said products can appear on Marketplace "if you have a shop with checkout" [S10, snippet].
- **WooCommerce never qualified:** its docs say "The Checkout with Facebook or Instagram option is not yet supported" [S11, snippet].
- **The route then closed for everyone:** from June to August 2025, Meta moved every Shop to website checkout [S12, secondary].
- **What a catalog still gets you:**
  - a Shop tab on the Facebook Page;
  - product tags in posts;
  - catalog ads, which can run in the paid **Marketplace ad placement** [S13, snippet]. That placement shows "Sponsored" ads, not listings.

### 4. eBay listings appear on Marketplace, but only ones that ship

> **Confidence:** medium. From eBay's own pages, but only as snippets.

- **Enrolment and fees:** eBay listings show on Facebook Marketplace automatically, with no fee and no opt-in step [S14, snippet].
- **Checkout:** the buyer completes the purchase on eBay [S14, snippet].
- **Shipped only:** "only listings with shipping options are shown on Facebook Marketplace" [S15, snippet]. Local-pickup listings may be added "in the future", with no date given.
- **Fit for Premier:** large appliances sold for local pickup or delivery don't qualify, and the route adds eBay selling fees.

### 5. Fully automatic unofficial posting breaks Meta's rules

> **Confidence:** medium-high. These are official policy texts, but only as snippets.

**Meta's Terms.** "You may not access or collect data from our Products using automated means (without our prior permission) … regardless of whether such automated access or collection is undertaken while logged-in" [S16, snippet].

**The Spam standard.** It prohibits posting "either manually or automatically, at very high frequencies." It also allows restrictions at lower frequencies when there is "repetitive content" [S17, snippet].

**Marketplace's stated purpose.** The Commerce Policies say "Facebook Marketplace is intended for consumer-to-consumer sales". Explicit enforcement against businesses applies only in the EEA, the Philippines and India [S18, snippet].

**How crosslisting tools work.** Vendoo, List Perfectly, Crosslist and Flyp post to Marketplace through a Chrome extension inside the user's own logged-in browser [S19, snippet/vendor]. No Meta API is involved. The tools range from:
- form-fill, where the user clicks Post (List Perfectly);
- to background autoposting with a queue (Crosslist).

Vendor help pages describe Facebook listing caps and temporary "listing jail".

**Risk for Premier.** A headless or cloud bot that holds the owner's Facebook session is the highest-risk version of this. The risk is losing access to the account or to Marketplace.

### 6. Official manual routes are improving

> **Confidence:** low to medium.

- **Seller app.** Meta launched "Seller, a Facebook app" on 2026-07-24. It is US-only, iOS-only for now, and includes bulk listing [S20, snippet/secondary]. No API or import feature was found.
- **Spreadsheet bulk upload.** Marketplace reportedly has a "Create multiple listings → Upload a spreadsheet" flow, with up to 50 items per sheet. The only source is a community document, so it is **unverified**. Check it in the owner's account before relying on it.

## Comparisons

| Route | Automatic? | Official? | Fits local-pickup appliances? | Cost | Account risk | Build effort in Premier |
|---|---|---|---|---|---|---|
| Graph API or partner feed | — | Not available to Premier | — | — | — | — |
| "Marketplace kit" in Premier (copy text, download photos, post by hand or in Seller app) | Semi (about 1 min per item) | Yes (posted by a human) | Yes | Free | Low | Small, frontend only |
| Meta for WooCommerce ≥ 3.7.7 → catalog → Page shop + catalog ads in Marketplace placement | Yes | Yes | Yes (as ads) | Ad spend | None | None (WordPress plugin) |
| eBay listings → syndicated to Marketplace | Yes | Yes | **No** (shipped only) | About 13% eBay fees | None | Large (new eBay channel) |
| Crosslister extension (List Perfectly form-fill) | Semi | No (unofficial, but a human clicks Post) | Yes | Subscription | Low to medium | None, but products must get into the tool |
| Custom Playwright or cloud bot | Yes | **No** (breaks the Terms) | Yes | Build + upkeep | **High** | Large and brittle |

## Codebase Context

**How products reach WooCommerce.** All shipment publishing goes through `api/woo.py`.
- New products are created at `api/woo.py:600-611` (`write_product_with_image_fallback`).
- The response returns `id`, `permalink` and stock at `api/woo.py:623-638`.
- Manual single items (`manual-item.js`) publish through the same Finish & Sync path (`streamlined-v2.js:377-498`).
- Website Inventory edits go through `api/product.py` and emit `website:product-write:after` on the in-browser bus (`live-product-editor.js:495`).

**No Meta code exists today.** There is no Facebook, Meta or eBay integration and no outbound webhooks. The only `facebook` matches are research blocklists (`api/enrich4.py:18`, `api/enrich5.py:143`, `api/market_price.py:26`).

**Gaps any Marketplace route would hit:**
- **Condition is always "new".** It is hard-coded at `api/woo.py:452` (also in `product.py`, `manual-item.js` and `woo_category_taxonomy.py`). Scratch & Dent and Used exist in the taxonomy but are never set.
- **Descriptions are HTML.** `html_description` builds tables, and Marketplace needs plain text.
- **Premier's photo copies expire.** They are deleted after 30 days (`api/images.py:22`, `PREMIER_IMAGE_RETENTION_DAYS`). Use the WooCommerce image URLs instead of `/media/<id>.jpg`.
- **No background jobs.** `vercel.json` has no `crons`, every function has `maxDuration: 30`, and there is no queue.

**Write safety.** Any new outbound publish should reuse `session_valid` and `write_enabled` / `listing_write_enabled` from `auth_guard.py`.

## Recommendations

1. **Tell the owner plainly.** Facebook does not let a business auto-post Marketplace listings. Any product claiming to do it is driving his personal account, and that risks a ban.
2. **Build a "Marketplace kit" button** on each product, in Website Inventory or after Finish & Sync. It should provide:
   - a plain-text title, the Premier price and condition;
   - a plain-text description with the dimensions;
   - a one-click photo download from the WooCommerce image URLs.

   This is frontend-only and needs no new credentials or ToS exposure. He then posts in Marketplace or the Seller app.
3. **Optionally, install Meta for WooCommerce (≥ 3.7.7) on the website.** No Premier code changes are needed, and every Premier publish then reaches the Meta catalog automatically. Use it only if he wants a Page shop or wants to run catalog ads, including in Marketplace. Note that it adds the Meta Pixel to the website, which affects the privacy notice.
4. **Do not build a browser bot, and do not give any cloud tool his Facebook login.**
5. **Treat Marketplace as a one-way channel.** When an item sells on the website, the Marketplace listing has to be marked sold by hand. Otherwise there is a real risk of selling the same unit twice.

## Recommended Beads

- `bd create "Marketplace kit: copy-ready listing text + photo download per product" -t feature -p 2 --notes "Severity: Minor / Confidence: Confirmed / Evidence: no official Marketplace API (facebook-python-business-sdk v26.0.2)"`
- `bd create "Support real listing condition (Scratch & Dent / Used) instead of hardcoded new" -t task -p 3 --notes "Severity: Minor / Confidence: Confirmed / Evidence: api/woo.py:452"`

## Open Questions

- **Bulk upload:** does the owner's Marketplace account offer spreadsheet bulk upload? If so, a CSV export from Premier would beat copy and paste.
- **eBay local pickup:** will eBay add local-pickup listings to Marketplace syndication? Check again in 2027.
- **Seller app:** will it gain an import feature or API?
- **About Shops page:** does the live page still mention Marketplace? Checking it needs a normal browser, since this container cannot fetch Meta pages.

## Sources

- **[S1]** [facebook-python-business-sdk](https://github.com/facebook/facebook-python-business-sdk) (`apiconfig.py`, `adobjects/page.py`, `productcatalog.py`, `productitem.py`)
  - Primary/Official code, v26.0.2, fetched 2026-10-07 [verified].
  - Shows no Page Marketplace edge and partner-only catalog edges.
- **[S2]** [Marketplace Partnerships, Meta for Developers](https://developers.facebook.com/docs/marketplace/partnerships/)
  - Official, undated [snippet].
  - EEA online classified ad services only.
- **[S3]** [Marketplace Integration Terms](https://www.facebook.com/legal/marketplacepartnerprogram)
  - Official, about 2025 [snippet].
  - "OCAS Partners", EEA.
- **[S4]** [Our Response to the EC's Decision on Facebook Marketplace](https://about.fb.com/news/2024/11/our-response-to-the-european-commissions-decision-on-facebook-marketplace/)
  - Official, 2024-11, updated 2025 [snippet].
- **[S5]** [Facebook Marketplace Gets a Glow Up](https://about.fb.com/news/2025/11/facebook-marketplace-gets-a-glow-up/)
  - Official, 2025-11 [snippet].
  - eBay and Poshmark inventory, with checkout on the partner's site.
- **[S6]** [Vehicle and home listings from partner catalogues discontinued](https://en-gb.facebook.com/business/help/442276120199473)
  - Official, 2021 [snippet].
- **[S7]** [EcommerceBytes: Marketplace cracks down on cars and rentals](https://www.ecommercebytes.com/2022/09/29/facebook-marketplace-cracks-down-on-cars-and-rental-listings/)
  - Secondary, 2022-09-29.
- **[S8]** [Meta for WooCommerce readme.txt](https://raw.githubusercontent.com/facebook/facebook-for-woocommerce/main/readme.txt)
  - Official, main branch on 2026-10-07 [verified].
- **[S9]** [Meta for WooCommerce changelog.txt](https://raw.githubusercontent.com/facebook/facebook-for-woocommerce/main/changelog.txt)
  - Official [verified].
  - REST sync fix in 3.7.7 (2026-09-22); shop and Instagram removals.
- **[S10]** [About Shops on Facebook and Instagram](https://www.facebook.com/business/help/2343035149322466)
  - Official, undated [snippet].
- **[S11]** [Meta for WooCommerce docs](https://woocommerce.com/document/facebook-for-woocommerce/)
  - Official (WooCommerce) [snippet].
- **[S12]** Shops move to website checkout in 2025
  - Secondary, June 2025.
  - [Feedonomics](https://feedonomics.com/blog/meta-removing-native-checkout/) and [PPC Land](https://ppc.land/meta-phases-out-facebook-and-instagram-shops-checkout-by-august-2025/), quoting Meta's "About changes to Shops and checkout" help article.
- **[S13]** [About Ads in Marketplace](https://www.facebook.com/business/help/1648521258544455)
  - Official [snippet].
- **[S14]** [eBay Help: eBay listings on Facebook Marketplace](https://www.ebay.com/help/selling/listings/ebay-listings-facebook-marketplace?id=5559)
  - Official (eBay) [snippet].
- **[S15]** [eBay Seller Center: Facebook Marketplace](https://www.ebay.com/sellercenter/news/2025-april/facebook-marketplace)
  - Official (eBay), 2025-04 [snippet].
- **[S16]** [Meta Terms of Service](https://www.facebook.com/terms/)
  - Official, current [snippet].
- **[S17]** [Meta Spam Community Standard](https://transparency.meta.com/policies/community-standards/spam/)
  - Official [snippet].
- **[S18]** [Meta Commerce Policies](https://www.facebook.com/policies_center/commerce/)
  - Official [snippet].
- **[S19]** Crosslisting vendor docs
  - Vendor [snippet].
  - [Crosslist Facebook FAQ](https://docs.crosslist.com/knowledge-base/marketplaces/facebook/facebook-faq), [List Perfectly](https://listperfectly.com/selling/how-to-crosslist-to-facebook-marketplace-from-other-marketplaces-or-list-perfectly/), [Vendoo help](https://help.vendoo.co/en/articles/6817366-i-can-t-list-on-facebook-marketplace).
- **[S20]** Seller app launch
  - Official and secondary, 2026-07-24 [snippet].
  - [Introducing Seller (Meta Newsroom)](https://about.fb.com/news/2026/07/introducing-seller-app-facebook-marketplace/) and [TechCrunch](https://techcrunch.com/2026/07/24/facebook-launches-a-dedicated-marketplace-app-for-sellers-adds-a-free-verification-system/).
