'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { isValidSignature } = require('../src/paystack');
const { parseShopPage, checkMinimum } = require('../src/catalog');
const { buildOrder } = require('../src/order');
const { renderOrderEmail } = require('../src/email');
const { createApp } = require('../src/server');
const { loadConfig } = require('../src/config');

const SECRET = 'sk_test_unit_secret';
const SHOP_HTML = fs.readFileSync(path.join(__dirname, '..', '..', 'preview', 'shop.html'), 'utf8');
const CATALOG = parseShopPage(SHOP_HTML);

function tx(overrides = {}) {
	return {
		status: 'success', reference: 'CNC-TEST-0001', amount: 2190000, currency: 'NGN',
		paid_at: '2026-12-07T10:00:00.000Z',
		customer: { email: 'ada@example.com' },
		metadata: {
			custom_fields: [
				{ variable_name: 'customer_name', value: 'Ada Okafor' },
				{ variable_name: 'phone', value: '0803 123 4567' },
				{ variable_name: 'delivery_address', value: '12 Example Street, Rayfield' },
				{ variable_name: 'state', value: 'Plateau' },
				{ variable_name: 'order_items', value: '2 x CNC Zobo Infusion (Tea Bags), 1 x CNC Moringa Detox' },
				{ variable_name: 'notes', value: 'Call before delivery' }
			],
			items: [{ id: 'zobo-tea', qty: 2, unit_price: 7300 }, { id: 'moringa-tea', qty: 1, unit_price: 7300 }]
		},
		...overrides
	};
}

/* ---------- pieces ---------- */

test('reads all 9 products and prices from the real shop page', () => {
	assert.equal(Object.keys(CATALOG).length, 9);
	assert.deepEqual(CATALOG['zobo-tea'], { id: 'zobo-tea', name: 'CNC Zobo Infusion (Tea Bags)', group: 'tea', price: 7300 });
	assert.equal(CATALOG['nutrifuels-bundle'].price, 20000);
	assert.equal(CATALOG['cinnamon-tea'].price, 7900);
});

test('signature check accepts Paystack-signed bodies only', () => {
	const body = Buffer.from('{"event":"charge.success"}');
	const good = crypto.createHmac('sha512', SECRET).update(body).digest('hex');
	assert.equal(isValidSignature(body, good, SECRET), true);
	assert.equal(isValidSignature(body, good, 'sk_test_other'), false);
	assert.equal(isValidSignature(body, 'abc', SECRET), false);
	assert.equal(isValidSignature(body, undefined, SECRET), false);
});

test('minimum-order rule matches the shop', () => {
	assert.equal(checkMinimum({ tea: 2 }), false);
	assert.equal(checkMinimum({ tea: 3 }), true);
	assert.equal(checkMinimum({ food: 3 }), false);
	assert.equal(checkMinimum({ food: 4 }), true);
	assert.equal(checkMinimum({ tea: 1, food: 2 }), false);
	assert.equal(checkMinimum({ tea: 1, food: 3 }), true);
	assert.equal(checkMinimum({ bundle: 1 }), true);
});

test('correct payment: verified, no issues', () => {
	const o = buildOrder(tx(), CATALOG);
	assert.equal(o.amountOk, true);
	assert.deepEqual(o.issues, []);
	assert.equal(o.expected, 21900);
	assert.deepEqual(o.lines.map(l => [l.qty, l.name]), [[2, 'CNC Zobo Infusion (Tea Bags)'], [1, 'CNC Moringa Detox']]);
	assert.equal(o.customer.state, 'Plateau');
});

test('tampered amount is flagged', () => {
	const o = buildOrder(tx({ amount: 100000 }), CATALOG);
	assert.equal(o.amountOk, false);
	assert.match(o.issues.join(), /Amount mismatch: paid ₦1,000 but these items cost ₦21,900/);
});

test('below-minimum order is flagged', () => {
	const t = tx({ amount: 730000 });
	t.metadata.items = [{ id: 'zobo-tea', qty: 1 }];
	const o = buildOrder(t, CATALOG);
	assert.equal(o.amountOk, true);
	assert.match(o.issues.join(), /below the minimum/);
});

test('metadata sent as a JSON string is understood', () => {
	const t = tx();
	t.metadata = JSON.stringify(t.metadata);
	assert.deepEqual(buildOrder(t, CATALOG).issues, []);
});

test('unknown product, missing items or no price list are flagged, never silently passed', () => {
	const t1 = tx(); t1.metadata.items.push({ id: 'tom-brown', qty: 1 });
	assert.match(buildOrder(t1, CATALOG).issues.join(), /Unknown product "tom-brown"/);
	const t2 = tx(); delete t2.metadata.items;
	assert.match(buildOrder(t2, CATALOG).issues.join(), /No item list/);
	assert.match(buildOrder(tx(), null).issues.join(), /could not be loaded/);
});

test('email: clean subject when verified, warning subject when flagged, HTML escaped', () => {
	const ok = renderOrderEmail(buildOrder(tx(), CATALOG));
	assert.equal(ok.subject, '✅ New paid order CNC-TEST-0001 · ₦21,900 (amount verified)');
	assert.match(ok.text, /\[ \] 2 x CNC Zobo Infusion \(Tea Bags\)/);
	assert.match(ok.text, /12 Example Street, Rayfield, Plateau/);
	const bad = renderOrderEmail(buildOrder(tx({ amount: 100 }), CATALOG));
	assert.match(bad.subject, /^⚠️ CHECK BEFORE SHIPPING/);
	const t = tx(); t.metadata.custom_fields[0].value = '<script>x</script>';
	assert.doesNotMatch(renderOrderEmail(buildOrder(t, CATALOG)).html, /<script>/);
});

test('config reports missing secrets and rejects a public key in the secret slot', () => {
	assert.deepEqual(loadConfig({}).missing, ['PAYSTACK_SECRET_KEY', 'SMTP_PASS']);
	assert.match(loadConfig({ PAYSTACK_SECRET_KEY: 'pk_live_x', SMTP_PASS: 'p' }).missing.join(), /must start with sk_/);
	assert.deepEqual(loadConfig({ PAYSTACK_SECRET_KEY: 'sk_live_x', EMAIL_PROVIDER: 'brevo', BREVO_API_KEY: 'k' }).missing, []);
	assert.deepEqual(loadConfig({ PAYSTACK_SECRET_KEY: 'sk_live_x', SMTP_PASS: 'p', ORDER_EMAIL_TO: 'a@x.com, b@x.com' }).config.orderEmailTo, ['a@x.com', 'b@x.com']);
});

/* ---------- full webhook flow over HTTP ---------- */

function startApp({ verifyResponse, failSend = 0 } = {}) {
	const sent = [];
	let verifyCalls = 0;
	let sendFailures = failSend;
	const fetchImpl = async (url, opts) => {
		assert.match(url, /^https:\/\/api\.paystack\.co\/transaction\/verify\//);
		assert.equal(opts.headers.Authorization, 'Bearer ' + SECRET);
		verifyCalls++;
		const body = verifyResponse || { status: true, data: tx() };
		return { ok: true, status: 200, json: async () => body };
	};
	const config = loadConfig({ PAYSTACK_SECRET_KEY: SECRET, SMTP_PASS: 'x' }).config;
	const server = createApp({
		config, fetchImpl,
		getCatalog: async () => CATALOG,
		send: async mail => { if (sendFailures-- > 0) throw new Error('smtp down'); sent.push(mail); },
		log: { info() {}, warn() {}, error() {} }
	});
	return new Promise(resolve => server.listen(0, () => resolve({
		server, sent, verifyCalls: () => verifyCalls,
		url: 'http://127.0.0.1:' + server.address().port
	})));
}

async function post(url, payload, { secret = SECRET, signature } = {}) {
	const body = JSON.stringify(payload);
	const sig = signature || crypto.createHmac('sha512', secret).update(body).digest('hex');
	const res = await fetch(url + '/paystack/webhook', { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-paystack-signature': sig } });
	return { status: res.status, text: await res.text() };
}

const EVENT = { event: 'charge.success', data: { reference: 'CNC-TEST-0001', amount: 2190000 } };

test('webhook: signed charge.success sends one packing email; duplicates are ignored', async () => {
	const app = await startApp();
	try {
		assert.deepEqual(await post(app.url, EVENT), { status: 200, text: 'ok' });
		assert.equal(app.sent.length, 1);
		assert.match(app.sent[0].subject, /^✅ New paid order CNC-TEST-0001/);
		assert.equal(app.sent[0].replyTo, 'ada@example.com');
		assert.deepEqual(await post(app.url, EVENT), { status: 200, text: 'already processed' });
		assert.equal(app.sent.length, 1);
	} finally { app.server.close(); }
});

test('webhook: forged signature is rejected without calling Paystack or emailing', async () => {
	const app = await startApp();
	try {
		assert.equal((await post(app.url, EVENT, { secret: 'sk_test_attacker' })).status, 401);
		assert.equal(app.verifyCalls(), 0);
		assert.equal(app.sent.length, 0);
	} finally { app.server.close(); }
});

test('webhook: email failure answers 500 so Paystack retries, then succeeds', async () => {
	const app = await startApp({ failSend: 1 });
	try {
		assert.equal((await post(app.url, EVENT)).status, 500);
		assert.equal(app.sent.length, 0);
		assert.equal((await post(app.url, EVENT)).status, 200);
		assert.equal(app.sent.length, 1);
	} finally { app.server.close(); }
});

test('webhook: other events, unpaid verifies and non-shop payments send nothing', async () => {
	let app = await startApp();
	try {
		assert.deepEqual(await post(app.url, { event: 'transfer.success', data: { reference: 'x' } }), { status: 200, text: 'ignored' });
	} finally { app.server.close(); }
	app = await startApp({ verifyResponse: { status: true, data: tx({ status: 'abandoned' }) } });
	try {
		assert.deepEqual(await post(app.url, EVENT), { status: 200, text: 'not successful' });
	} finally { app.server.close(); }
	app = await startApp({ verifyResponse: { status: true, data: { status: 'success', reference: 'T12345', amount: 500000, metadata: {} } } });
	try {
		assert.deepEqual(await post(app.url, { event: 'charge.success', data: { reference: 'T12345' } }), { status: 200, text: 'not a shop order' });
		assert.equal(app.sent.length, 0);
	} finally { app.server.close(); }
});

test('health check responds for Railway', async () => {
	const app = await startApp();
	try {
		const res = await fetch(app.url + '/health');
		assert.equal(res.status, 200);
		assert.equal((await fetch(app.url + '/anything')).status, 404);
	} finally { app.server.close(); }
});

test('price list: retries a network blip, then caches; keeps last good copy if the site is down', async () => {
	const { createCatalog } = require('../src/catalog');
	let calls = 0, mode = 'blip-then-ok', t = 0;
	const fetchImpl = async () => {
		calls++;
		if (mode === 'down' || (mode === 'blip-then-ok' && calls === 1)) throw new Error('fetch failed');
		return { ok: true, status: 200, text: async () => SHOP_HTML };
	};
	const get = createCatalog('https://example.test/shop.html', fetchImpl, () => t, 0);
	assert.equal(Object.keys(await get()).length, 9);
	assert.equal(calls, 2);
	await get();
	assert.equal(calls, 2, 'served from cache');
	t += 11 * 60 * 1000; mode = 'down';
	assert.equal(Object.keys(await get()).length, 9, 'falls back to last good copy');
	const cold = createCatalog('https://example.test/shop.html', async () => { throw new Error('down'); }, () => 0, 0);
	assert.equal(await cold(), null);
});
