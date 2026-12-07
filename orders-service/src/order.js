'use strict';

const { checkMinimum } = require('./catalog');

function parseMetadata(meta) {
	if (!meta) return {};
	if (typeof meta === 'string') {
		try { return JSON.parse(meta) || {}; } catch (e) { return {}; }
	}
	return meta;
}

// Turn a Paystack-verified transaction into a packing order, and check it:
// the amount paid must equal the shop's prices for the items, and the
// order must meet the minimum. Anything off is listed in `issues`, which
// flags the email so nobody ships it without a look.
function buildOrder(tx, catalog) {
	const meta = parseMetadata(tx.metadata);
	const fields = {};
	(meta.custom_fields || []).forEach(f => { if (f && f.variable_name) fields[f.variable_name] = String(f.value == null ? '' : f.value); });

	const issues = [];
	const paid = Number(tx.amount) / 100;
	const counts = { tea: 0, food: 0, bundle: 0 };
	let expected = 0;
	let canCheckPrice = !!catalog;

	const rawItems = Array.isArray(meta.items) ? meta.items : [];
	const lines = rawItems.map(item => {
		const qty = Math.max(0, parseInt(item && item.qty, 10) || 0);
		const id = String(item && item.id || '');
		const product = catalog && catalog[id];
		if (!product) {
			canCheckPrice = false;
			if (catalog) issues.push('Unknown product "' + id + '" in the order. It may have been removed from the shop.');
			return { id, name: id, qty, unitPrice: null, total: null };
		}
		counts[product.group] += qty;
		expected += product.price * qty;
		return { id, name: product.name, qty, unitPrice: product.price, total: product.price * qty };
	}).filter(l => l.qty > 0);

	if (!lines.length) {
		canCheckPrice = false;
		issues.push('No item list was attached to this payment. Check the Paystack dashboard before packing.');
	}
	if (!catalog) issues.push('The shop price list could not be loaded, so the amount was not checked.');
	if (tx.currency && tx.currency !== 'NGN') issues.push('Paid in ' + tx.currency + ', not NGN.');

	let amountOk = null;
	if (canCheckPrice && lines.length) {
		amountOk = expected === paid;
		if (!amountOk) issues.push('Amount mismatch: paid ₦' + paid.toLocaleString('en-NG') + ' but these items cost ₦' + expected.toLocaleString('en-NG') + '. Do not ship until resolved.');
		if (!checkMinimum(counts)) issues.push('This order is below the minimum order (teas 3, foods 4, mixed 4).');
	}

	return {
		reference: tx.reference,
		paidAt: tx.paid_at || tx.paidAt || tx.transaction_date || null,
		paid,
		expected: canCheckPrice ? expected : null,
		amountOk,
		lines,
		orderText: fields.order_items || '',
		customer: {
			name: fields.customer_name || [tx.customer && tx.customer.first_name, tx.customer && tx.customer.last_name].filter(Boolean).join(' '),
			email: (tx.customer && tx.customer.email) || '',
			phone: fields.phone || (tx.customer && tx.customer.phone) || '',
			address: fields.delivery_address || '',
			state: fields.state || '',
			notes: fields.notes && fields.notes !== '-' ? fields.notes : ''
		},
		issues
	};
}

module.exports = { buildOrder, parseMetadata };
