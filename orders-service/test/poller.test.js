'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { parseShopPage } = require('../src/catalog');
const { createApp } = require('../src/server');
const { loadConfig } = require('../src/config');
const { createStore } = require('../src/store');

const SECRET = 'sk_test_unit_secret';
const CATALOG = parseShopPage(fs.readFileSync(path.join(__dirname, '..', '..', 'preview', 'shop.html'), 'utf8'));
const quiet = { info() {}, warn() {}, error() {} };

function shopTx(reference) {
	return {
		status: 'success', reference, amount: 2190000, currency: 'NGN',
		customer: { email: 'ada@example.com' },
		metadata: {
			custom_fields: [{ variable_name: 'customer_name', value: 'Ada' }, { variable_name: 'state', value: 'Lagos' }],
			items: [{ id: 'zobo-tea', qty: 2 }, { id: 'moringa-tea', qty: 1 }]
		}
	};
}

// A fake Paystack: `transactions` is what the list endpoint returns.
function fakePaystack(transactions, { listFails = false, perPageSeen = [] } = {}) {
	const calls = { list: [], verify: [] };
	const fetchImpl = async (url, opts) => {
		assert.equal(opts.headers.Authorization, 'Bearer ' + SECRET);
		const u = new URL(url);
		if (u.pathname === '/transaction') {
			calls.list.push(Object.fromEntries(u.searchParams));
			if (listFails) return { ok: false, status: 503, json: async () => ({ status: false, message: 'down' }) };
			const page = Number(u.searchParams.get('page')), per = Number(u.searchParams.get('perPage'));
			perPageSeen.push(per);
			const data = transactions.slice((page - 1) * per, page * per);
			return { ok: true, status: 200, json: async () => ({ status: true, data, meta: { pageCount: Math.ceil(transactions.length / per) } }) };
		}
		const ref = decodeURIComponent(u.pathname.split('/').pop());
		calls.verify.push(ref);
		const tx = transactions.find(t => t.reference === ref);
		return { ok: true, status: 200, json: async () => ({ status: true, data: tx }) };
	};
	return { fetchImpl, calls };
}

function app({ transactions, stateDir = '', failSendFor = new Set(), now = () => Date.parse('2026-12-08T12:00:00Z'), listFails }) {
	const sent = [];
	const ps = fakePaystack(transactions, { listFails });
	const config = loadConfig({ PAYSTACK_SECRET_KEY: SECRET, SMTP_PASS: 'x', STATE_DIR: stateDir }).config;
	const server = createApp({
		config, fetchImpl: ps.fetchImpl, getCatalog: async () => CATALOG, log: quiet, now,
		send: async mail => {
			const ref = mail.subject.match(/CNC-[A-Z0-9-]+/)[0];
			if (failSendFor.has(ref)) throw new Error('smtp down');
			sent.push(ref);
		}
	});
	return { server, sent, calls: ps.calls };
}

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cnc-orders-'));

test('check emails new shop orders only, skipping other payments on the account', async () => {
	const { server, sent, calls } = app({ transactions: [
		shopTx('CNC-AAA-1111'),
		{ status: 'success', reference: 'T987654321', amount: 500000, metadata: {} }, // e.g. the other system's payment
		shopTx('CNC-BBB-2222')
	] });
	await server.poller.checkOnce();
	assert.deepEqual(sent, ['CNC-AAA-1111', 'CNC-BBB-2222']);
	assert.deepEqual(calls.verify, ['CNC-AAA-1111', 'CNC-BBB-2222'], 'non-shop payment never fetched');
	assert.equal(calls.list[0].status, 'success');
	const st = server.poller.status();
	assert.equal(st.lastCheckOk, true);
	assert.equal(st.ordersEmailedLastCheck, 2);
});

test('no repeat emails on the next check, and none after a restart when a volume is used', async () => {
	const dir = tmpDir();
	const txs = [shopTx('CNC-AAA-1111')];
	let a = app({ transactions: txs, stateDir: dir });
	await a.server.poller.checkOnce();
	await a.server.poller.checkOnce();
	assert.deepEqual(a.sent, ['CNC-AAA-1111']);

	// "Restart": a brand-new app reading the same volume.
	txs.push(shopTx('CNC-CCC-3333'));
	a = app({ transactions: txs, stateDir: dir });
	assert.equal(a.server.store.persistent(), true);
	await a.server.poller.checkOnce();
	assert.deepEqual(a.sent, ['CNC-CCC-3333']);
});

test('lookback window: first run looks back 24h; later runs overlap 2h before the last check', async () => {
	let t = Date.parse('2026-12-08T12:00:00Z');
	const dir = tmpDir();
	const { server, calls } = app({ transactions: [], stateDir: dir, now: () => t });
	await server.poller.checkOnce();
	assert.equal(calls.list[0].from, '2026-12-07T12:00:00.000Z');
	t += 2 * 60 * 1000;
	await server.poller.checkOnce();
	assert.equal(calls.list[1].from, '2026-12-08T10:00:00.000Z');
});

test('without a volume, a restart only looks back 2h, so it cannot resend a day of orders', async () => {
	const { server, calls } = app({ transactions: [] });
	assert.equal(server.store.persistent(), false);
	await server.poller.checkOnce();
	assert.equal(calls.list[0].from, '2026-12-08T10:00:00.000Z');
});

test('a failed email is retried on the next check, and the window does not move past it', async () => {
	const dir = tmpDir();
	const failing = new Set(['CNC-AAA-1111']);
	const txs = [shopTx('CNC-AAA-1111'), shopTx('CNC-BBB-2222')];
	let t = Date.parse('2026-12-08T12:00:00Z');
	const { server, sent, calls } = app({ transactions: txs, stateDir: dir, failSendFor: failing, now: () => t });
	await server.poller.checkOnce();
	assert.deepEqual(sent, ['CNC-BBB-2222']);
	assert.equal(server.poller.status().lastCheckOk, false);
	failing.clear();
	t += 2 * 60 * 1000;
	await server.poller.checkOnce();
	assert.deepEqual(sent, ['CNC-BBB-2222', 'CNC-AAA-1111']);
	assert.equal(calls.list[1].from, '2026-12-07T12:02:00.000Z', 'still the full 24h lookback: the window only moves once everything is sent');
});

test('Paystack being unreachable is reported and retried, nothing is lost', async () => {
	const { server, sent } = app({ transactions: [shopTx('CNC-AAA-1111')], listFails: true });
	await server.poller.checkOnce();
	assert.deepEqual(sent, []);
	const st = server.poller.status();
	assert.equal(st.lastCheckOk, false);
	assert.match(st.lastError, /Paystack list failed: HTTP 503/);
	assert.equal(server.store.getCursor(), null);
});

test('reads every page when there are many payments', async () => {
	const txs = [];
	for (let i = 0; i < 230; i++) txs.push({ status: 'success', reference: 'T' + i, amount: 100, metadata: {} });
	txs.push(shopTx('CNC-LAST-9999'));
	const { server, sent, calls } = app({ transactions: txs });
	await server.poller.checkOnce();
	assert.deepEqual(sent, ['CNC-LAST-9999']);
	assert.equal(calls.list.length, 3);
});

test('webhook and check share one record: an order is never emailed twice', async () => {
	const { server, sent } = app({ transactions: [shopTx('CNC-AAA-1111')] });
	assert.deepEqual(await server.processReference('CNC-AAA-1111'), [200, 'ok']);
	await server.poller.checkOnce();
	assert.deepEqual(sent, ['CNC-AAA-1111']);
});

test('store survives a corrupt or unwritable folder by falling back to memory', () => {
	const dir = tmpDir();
	fs.writeFileSync(path.join(dir, 'orders-state.json'), '{not json');
	const s = createStore(dir, quiet);
	assert.equal(s.persistent(), false);
	s.add('CNC-X');
	assert.equal(s.has('CNC-X'), true);
});

test('/status reports health without any customer data', async () => {
	const { server } = app({ transactions: [shopTx('CNC-AAA-1111')] });
	await server.poller.checkOnce();
	await new Promise(r => server.listen(0, r));
	try {
		const res = await fetch('http://127.0.0.1:' + server.address().port + '/status');
		const body = await res.text();
		const st = JSON.parse(body);
		assert.equal(st.checkingPaystack, true);
		assert.equal(st.lastCheckOk, true);
		assert.equal(st.ordersRemembered, 1);
		assert.doesNotMatch(body, /ada@example|Ada|CNC-AAA/);
	} finally { server.close(); }
});
