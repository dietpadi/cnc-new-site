'use strict';

const crypto = require('crypto');

// Paystack signs every webhook: HMAC-SHA512 of the raw request body, keyed
// with the account's secret key, sent as the x-paystack-signature header.
function isValidSignature(rawBody, signature, secretKey) {
	if (!signature || !secretKey) return false;
	const expected = crypto.createHmac('sha512', secretKey).update(rawBody).digest('hex');
	const a = Buffer.from(expected, 'utf8');
	const b = Buffer.from(String(signature), 'utf8');
	return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Never trust the webhook body alone: ask Paystack for the transaction.
async function verifyTransaction(reference, secretKey, fetchImpl = fetch) {
	const res = await fetchImpl('https://api.paystack.co/transaction/verify/' + encodeURIComponent(reference), {
		headers: { Authorization: 'Bearer ' + secretKey }
	});
	const body = await res.json().catch(() => null);
	if (!res.ok || !body || body.status !== true || !body.data) {
		throw new Error('Paystack verify failed for ' + reference + ': HTTP ' + res.status + ' ' + (body && body.message || ''));
	}
	return body.data;
}

// One page of successful transactions created on or after `from` (ISO date).
async function listSuccessfulTransactions({ from, page = 1, perPage = 100 }, secretKey, fetchImpl = fetch) {
	const qs = new URLSearchParams({ status: 'success', from, page: String(page), perPage: String(perPage) });
	const res = await fetchImpl('https://api.paystack.co/transaction?' + qs.toString(), {
		headers: { Authorization: 'Bearer ' + secretKey }
	});
	const body = await res.json().catch(() => null);
	if (!res.ok || !body || body.status !== true || !Array.isArray(body.data)) {
		throw new Error('Paystack list failed: HTTP ' + res.status + ' ' + (body && body.message || ''));
	}
	return { data: body.data, pageCount: body.meta && Number(body.meta.pageCount) || null };
}

module.exports = { isValidSignature, verifyTransaction, listSuccessfulTransactions };
