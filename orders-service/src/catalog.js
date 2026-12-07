'use strict';

// The shop page is the single source of truth for products and prices:
// every product card carries data-id, data-name, data-group and data-price
// (see preview/shop.html). Reading them from the live page means the price
// check can never drift from what customers were actually shown.

const CACHE_MS = 10 * 60 * 1000;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" };
function decode(s) {
	return s.replace(/&(amp|lt|gt|quot|#39|apos);/g, (m, e) => ENTITIES[e]);
}

function parseShopPage(html) {
	const products = {};
	const tagRe = /<[a-z]+\b[^>]*\bclass="[^"]*\bproduct\b[^"]*"[^>]*>/gi;
	let m;
	while ((m = tagRe.exec(html))) {
		const tag = m[0];
		const attr = name => {
			const a = tag.match(new RegExp('\\bdata-' + name + '="([^"]*)"'));
			return a ? decode(a[1]) : null;
		};
		const id = attr('id'), name = attr('name'), group = attr('group'), price = Number(attr('price'));
		if (!id || !name || !['tea', 'food', 'bundle'].includes(group) || !(price > 0)) continue;
		products[id] = { id, name, group, price };
	}
	return products;
}

// Minimum-order rule, identical to preview/assets/basket.js.
function checkMinimum(counts) {
	const { tea = 0, food = 0, bundle = 0 } = counts;
	if (bundle > 0) return true;
	if (food === 0) return tea >= 3;
	if (tea === 0) return food >= 4;
	return tea + food >= 4;
}

function createCatalog(shopUrl, fetchImpl = fetch, now = Date.now, retryDelayMs = 1000) {
	let cached = null;
	let fetchedAt = 0;

	return async function getCatalog() {
		if (cached && now() - fetchedAt < CACHE_MS) return cached;
		// A few tries, because a one-off network blip would otherwise flag a
		// perfectly good order as "could not check the price".
		for (let attempt = 1; attempt <= 3; attempt++) {
			try {
				const res = await fetchImpl(shopUrl + (shopUrl.includes('?') ? '&' : '?') + 'orders-check=' + now());
				if (!res.ok) throw new Error('HTTP ' + res.status);
				const products = parseShopPage(await res.text());
				if (!Object.keys(products).length) throw new Error('no products found on page');
				cached = products;
				fetchedAt = now();
				return cached;
			} catch (err) {
				console.error('[catalog] attempt ' + attempt + ' could not load shop page:', err.message);
				if (attempt < 3) await new Promise(r => setTimeout(r, retryDelayMs * attempt));
			}
		}
		// Fall back to the last good copy; null means "can't check prices".
		return cached;
	};
}

module.exports = { parseShopPage, checkMinimum, createCatalog };
