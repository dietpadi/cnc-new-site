'use strict';

// CNC Smartfoods orders service.
//
// Finds every paid shop order and emails a packing slip to ORDER_EMAIL_TO.
// Orders are found by checking Paystack's API every couple of minutes
// (src/poller.js), because the Paystack account's one webhook URL is used
// by another system. A webhook endpoint (POST /paystack/webhook) also
// exists, ready if a webhook is ever pointed here; both paths share the
// same handling and the same record of emailed orders, so an order is
// never emailed twice.
//
// For each order: re-fetch the transaction from Paystack's API, check the
// amount against the live shop prices, then email.

const http = require('http');
const { loadConfig } = require('./config');
const { isValidSignature, verifyTransaction } = require('./paystack');
const { createCatalog } = require('./catalog');
const { buildOrder } = require('./order');
const { renderOrderEmail, createMailer } = require('./email');
const { createStore } = require('./store');
const { createPoller } = require('./poller');

const MAX_BODY = 1024 * 1024;

function isShopPayment(tx) {
	const meta = typeof tx.metadata === 'string' ? tx.metadata : JSON.stringify(tx.metadata || {});
	return /^CNC-/.test(String(tx.reference || '')) || /"items"\s*:/.test(meta);
}

function createApp({ config, fetchImpl = fetch, send, getCatalog, store, log = console, now = Date.now }) {
	getCatalog = getCatalog || createCatalog(config.shopUrl, fetchImpl);
	send = send || createMailer(config, fetchImpl);
	store = store || createStore(config.stateDir, log, now);
	const inFlight = new Set();

	// Returns [httpStatus, message]. 5xx/409 mean "not done, try again later".
	async function processReference(reference) {
		if (store.has(reference)) return [200, 'already processed'];
		if (inFlight.has(reference)) return [409, 'in progress'];
		inFlight.add(reference);
		try {
			const tx = await verifyTransaction(reference, config.paystackSecretKey, fetchImpl);
			if (tx.status !== 'success') { log.warn('[order] ' + reference + ' not successful on verify: ' + tx.status); return [200, 'not successful']; }
			if (!isShopPayment(tx)) { store.add(reference); log.info('[order] ' + reference + ' is not a shop order, skipped'); return [200, 'not a shop order']; }

			const order = buildOrder(tx, await getCatalog());
			await send({ ...renderOrderEmail(order), replyTo: order.customer.email });
			store.add(reference);
			log.info('[order] ' + reference + ' emailed' + (order.issues.length ? ' WITH ISSUES: ' + order.issues.join(' | ') : ''));
			return [200, 'ok'];
		} catch (err) {
			log.error('[order] ' + reference + ' failed, will retry:', err.message);
			return [500, 'error'];
		} finally {
			inFlight.delete(reference);
		}
	}

	async function handleWebhook(raw, signature) {
		if (!isValidSignature(raw, signature, config.paystackSecretKey)) return [401, 'invalid signature'];
		let event;
		try { event = JSON.parse(raw.toString('utf8')); } catch (e) { return [400, 'bad json']; }
		if (event.event !== 'charge.success' || !event.data || !event.data.reference) return [200, 'ignored'];
		return processReference(String(event.data.reference));
	}

	// Without a volume, a restart forgets what was emailed: look back only as
	// far as the normal overlap so a restart can't resend a day of orders.
	const pollerConfig = store.persistent() ? config : { ...config, firstRunLookbackMs: config.pollOverlapMs };
	const poller = createPoller({ config: pollerConfig, store, processReference, fetchImpl, log, now });

	const server = http.createServer((req, res) => {
		const reply = (code, msg, type = 'text/plain') => { res.writeHead(code, { 'content-type': type }); res.end(msg); };
		const path = req.url.split('?')[0];

		if (req.method === 'GET' && (path === '/health' || path === '/')) return reply(200, 'ok');
		// Operational status only: no customer data.
		if (req.method === 'GET' && path === '/status') {
			return reply(200, JSON.stringify({
				checkingPaystack: config.pollEnabled,
				checkEverySeconds: config.pollIntervalMs / 1000,
				rememberingOrdersOnDisk: store.persistent(),
				ordersRemembered: store.count(),
				...poller.status()
			}, null, 1), 'application/json');
		}
		if (req.method !== 'POST' || path !== '/paystack/webhook') return reply(404, 'not found');

		const chunks = [];
		let size = 0;
		req.on('data', c => {
			size += c.length;
			if (size > MAX_BODY) { reply(413, 'too large'); req.destroy(); return; }
			chunks.push(c);
		});
		req.on('end', () => {
			if (res.writableEnded) return;
			handleWebhook(Buffer.concat(chunks), req.headers['x-paystack-signature'])
				.then(([code, msg]) => reply(code, msg))
				.catch(err => { log.error('[webhook] unexpected', err); reply(500, 'error'); });
		});
	});

	server.poller = poller;
	server.store = store;
	server.processReference = processReference;
	return server;
}

if (require.main === module) {
	const { config, missing } = loadConfig();
	if (missing.length) {
		console.error('Orders service cannot start. Set these variables in Railway: ' + missing.join(', '));
		process.exit(1);
	}
	const server = createApp({ config });
	server.listen(config.port, () => {
		console.log('Orders service listening on port ' + config.port + ', emailing ' + config.orderEmailTo.join(', ') + ' via ' + config.email.provider);
		if (!server.store.persistent()) {
			console.warn('WARNING: STATE_DIR is not set to a Railway volume. Emailed orders are only remembered until the next restart.');
		}
		if (config.pollEnabled) {
			console.log('Checking Paystack for new orders every ' + config.pollIntervalMs / 1000 + 's');
			server.poller.start();
		}
	});
}

module.exports = { createApp, isShopPayment };
