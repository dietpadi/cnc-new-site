'use strict';

const { listSuccessfulTransactions } = require('./paystack');

const MAX_PAGES = 20;
const PER_PAGE = 100;

// Every few minutes, ask Paystack for successful payments and email any
// shop order (reference starting "CNC-") not emailed before. Used instead
// of a webhook because the account's single webhook URL already belongs to
// another system.
//
// Paystack filters by when a transaction was *created*, which is when the
// customer opened checkout, possibly a while before they paid. So each
// check looks back `overlapMs` before the previous one; the store makes
// sure nothing is emailed twice.
function createPoller({ config, store, processReference, fetchImpl = fetch, log = console, now = Date.now }) {
	const status = { lastCheckAt: null, lastCheckOk: null, lastError: null, ordersEmailedLastCheck: 0 };
	let running = false;
	let timer = null;

	async function checkOnce() {
		if (running) return;
		running = true;
		const startedAt = now();
		const cursor = store.getCursor();
		const fromMs = cursor ? Date.parse(cursor) - config.pollOverlapMs : startedAt - config.firstRunLookbackMs;
		try {
			const refs = [];
			for (let page = 1; page <= MAX_PAGES; page++) {
				const { data, pageCount } = await listSuccessfulTransactions(
					{ from: new Date(fromMs).toISOString(), page, perPage: PER_PAGE },
					config.paystackSecretKey, fetchImpl);
				data.forEach(tx => {
					const ref = String(tx.reference || '');
					if (tx.status === 'success' && /^CNC-/.test(ref) && !store.has(ref) && !refs.includes(ref)) refs.push(ref);
				});
				if (data.length < PER_PAGE || (pageCount && page >= pageCount)) break;
			}

			let allSent = true, emailed = 0;
			for (const ref of refs) {
				const [code, msg] = await processReference(ref);
				if (code >= 500 || code === 409) allSent = false;
				else if (msg === 'ok') emailed++;
			}
			// Only move forward once every order found has been handled, so a
			// failed email is retried on the next check instead of skipped.
			if (allSent) store.setCursor(new Date(startedAt).toISOString());

			Object.assign(status, { lastCheckAt: new Date(startedAt).toISOString(), lastCheckOk: allSent, lastError: allSent ? null : 'some order emails failed; retrying next check', ordersEmailedLastCheck: emailed });
			if (refs.length) log.info('[poll] found ' + refs.length + ' new order(s), emailed ' + emailed);
		} catch (err) {
			Object.assign(status, { lastCheckAt: new Date(startedAt).toISOString(), lastCheckOk: false, lastError: err.message, ordersEmailedLastCheck: 0 });
			log.error('[poll] check failed, will retry:', err.message);
		} finally {
			running = false;
		}
	}

	return {
		checkOnce,
		status: () => ({ ...status }),
		start() {
			const tick = () => checkOnce().finally(() => { timer = setTimeout(tick, config.pollIntervalMs); });
			timer = setTimeout(tick, config.pollInitialDelayMs);
		},
		stop() { clearTimeout(timer); }
	};
}

module.exports = { createPoller };
