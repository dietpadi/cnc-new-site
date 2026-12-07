'use strict';

// CNC Smartfoods orders service.
//
// Paystack calls POST /paystack/webhook after every payment. For each
// successful shop payment we: check Paystack's signature, re-fetch the
// transaction from Paystack's API, check the amount against the live shop
// prices, then email a packing slip to ORDER_EMAIL_TO.
//
// We only answer 200 once the email is sent; any failure answers 500 so
// Paystack retries the webhook later.

const http = require('http');
const { loadConfig } = require('./config');
const { isValidSignature, verifyTransaction } = require('./paystack');
const { createCatalog } = require('./catalog');
const { buildOrder } = require('./order');
const { renderOrderEmail, createMailer } = require('./email');

const MAX_BODY = 1024 * 1024;

function isShopPayment(tx) {
	const meta = typeof tx.metadata === 'string' ? tx.metadata : JSON.stringify(tx.metadata || {});
	return /^CNC-/.test(String(tx.reference || '')) || /"items"\s*:/.test(meta);
}

function createApp({ config, fetchImpl = fetch, send, getCatalog, log = console }) {
	getCatalog = getCatalog || createCatalog(config.shopUrl, fetchImpl);
	send = send || createMailer(config, fetchImpl);
	// Paystack can deliver the same event more than once. This in-memory
	// record stops duplicate emails while the service is running; after a
	// restart a rare duplicate email is possible (same reference = same order).
	const done = new Set();
	const inFlight = new Set();

	async function handleWebhook(raw, signature) {
		if (!isValidSignature(raw, signature, config.paystackSecretKey)) return [401, 'invalid signature'];

		let event;
		try { event = JSON.parse(raw.toString('utf8')); } catch (e) { return [400, 'bad json']; }
		if (event.event !== 'charge.success' || !event.data || !event.data.reference) return [200, 'ignored'];

		const reference = String(event.data.reference);
		if (done.has(reference)) return [200, 'already processed'];
		if (inFlight.has(reference)) return [409, 'in progress'];
		inFlight.add(reference);
		try {
			const tx = await verifyTransaction(reference, config.paystackSecretKey, fetchImpl);
			if (tx.status !== 'success') { log.warn('[webhook] ' + reference + ' not successful on verify: ' + tx.status); return [200, 'not successful']; }
			if (!isShopPayment(tx)) { done.add(reference); log.info('[webhook] ' + reference + ' is not a shop order, skipped'); return [200, 'not a shop order']; }

			const order = buildOrder(tx, await getCatalog());
			const mail = renderOrderEmail(order);
			await send({ ...mail, replyTo: order.customer.email });
			done.add(reference);
			log.info('[webhook] ' + reference + ' emailed' + (order.issues.length ? ' WITH ISSUES: ' + order.issues.join(' | ') : ''));
			return [200, 'ok'];
		} catch (err) {
			log.error('[webhook] ' + reference + ' failed, Paystack will retry:', err.message);
			return [500, 'error'];
		} finally {
			inFlight.delete(reference);
		}
	}

	return http.createServer((req, res) => {
		const reply = (code, msg) => { res.writeHead(code, { 'content-type': 'text/plain' }); res.end(msg); };
		const path = req.url.split('?')[0];

		if (req.method === 'GET' && (path === '/health' || path === '/')) return reply(200, 'ok');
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
}

if (require.main === module) {
	const { config, missing } = loadConfig();
	if (missing.length) {
		console.error('Orders service cannot start. Set these variables in Railway: ' + missing.join(', '));
		process.exit(1);
	}
	createApp({ config }).listen(config.port, () => {
		console.log('Orders service listening on port ' + config.port + ', emailing ' + config.orderEmailTo.join(', ') + ' via ' + config.email.provider);
	});
}

module.exports = { createApp, isShopPayment };
