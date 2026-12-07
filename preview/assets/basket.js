/* CNC Smartfoods basket — shop.html only.
 *
 * Products are read from the page: every .card.product carries data-id,
 * data-name, data-group (tea | food | bundle) and data-price (naira,
 * delivery already included). Change a price there and both the card and
 * the checkout total follow.
 *
 * Minimum-order rule (free delivery is priced into each item):
 *   - teas only:            at least 3
 *   - foods only:           at least 4
 *   - teas + foods mixed:   at least 4 items in total
 *   - any order containing a bundle is always accepted
 *
 * Checkout opens Paystack's popup with the public key from the dialog's
 * data-paystack-key attribute. If that attribute is empty, checkout sends
 * the order to WhatsApp instead, so the shop still works before the key
 * is added. This is a static site with no server, so check each paid
 * order's amount against its items in the Paystack dashboard before
 * shipping.
 */
(function () {
	'use strict';

	var WHATSAPP_NUMBER = '2349046758079';
	var PAYSTACK_SRC = 'https://js.paystack.co/v1/inline.js';
	var STORAGE_KEY = 'cnc-basket-v1';
	var MAX_QTY = 50;
	var MIN_TEA = 3;
	var MIN_FOOD = 4;
	var MIN_MIXED = 4;

	var products = {};
	var productOrder = [];
	var basket = {};
	var busy = false;

	var $ = function (id) { return document.getElementById(id); };

	function naira(n) { return '₦' + n.toLocaleString('en-NG'); }
	function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

	/* ---------- storage (best effort: private mode etc. may refuse) ---------- */

	function load() {
		try {
			var saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
			Object.keys(saved).forEach(function (id) {
				var q = parseInt(saved[id], 10);
				if (products[id] && q > 0) basket[id] = Math.min(q, MAX_QTY);
			});
		} catch (e) { /* start empty */ }
	}

	function save() {
		try { localStorage.setItem(STORAGE_KEY, JSON.stringify(basket)); } catch (e) { /* ignore */ }
	}

	/* ---------- basket maths ---------- */

	function totals() {
		var t = { tea: 0, food: 0, bundle: 0, items: 0, total: 0 };
		Object.keys(basket).forEach(function (id) {
			var p = products[id], q = basket[id];
			t[p.group] += q;
			t.items += q;
			t.total += p.price * q;
		});
		return t;
	}

	function rule(t) {
		if (t.items === 0) return { ok: false, message: '' };
		if (t.bundle > 0) return { ok: true, message: '' };
		var need;
		if (t.food === 0 && t.tea < MIN_TEA) {
			need = MIN_TEA - t.tea;
			return { ok: false, message: 'Add ' + plural(need, 'more tea', 'more teas') + ' to reach the minimum of ' + MIN_TEA + ' (mix and match).' };
		}
		if (t.tea === 0 && t.food < MIN_FOOD) {
			need = MIN_FOOD - t.food;
			return { ok: false, message: 'Add ' + plural(need, 'more food pack', 'more food packs') + ' to reach the minimum of ' + MIN_FOOD + ' (mix and match).' };
		}
		if (t.tea > 0 && t.food > 0 && t.items < MIN_MIXED) {
			need = MIN_MIXED - t.items;
			return { ok: false, message: 'Add ' + plural(need, 'more item', 'more items') + '. Orders mixing teas and foods need at least ' + MIN_MIXED + ' items.' };
		}
		return { ok: true, message: '' };
	}

	function lines() {
		return productOrder.filter(function (id) { return basket[id]; }).map(function (id) {
			var p = products[id];
			return { id: id, name: p.name, qty: basket[id], price: p.price, total: p.price * basket[id] };
		});
	}

	function setQty(id, qty) {
		if (!products[id]) return;
		qty = Math.max(0, Math.min(MAX_QTY, qty));
		if (qty === 0) delete basket[id]; else basket[id] = qty;
		save();
		render();
	}

	/* ---------- rendering ---------- */

	function stepper(id, name, qty) {
		var wrap = document.createElement('div');
		wrap.className = 'qty';
		var dec = document.createElement('button');
		dec.type = 'button'; dec.className = 'qty-btn';
		dec.dataset.act = 'dec'; dec.dataset.id = id;
		dec.setAttribute('aria-label', 'Remove one ' + name);
		dec.textContent = '−';
		var val = document.createElement('span');
		val.className = 'qty-val';
		val.textContent = qty;
		val.setAttribute('aria-label', 'Quantity of ' + name + ': ' + qty);
		var inc = document.createElement('button');
		inc.type = 'button'; inc.className = 'qty-btn';
		inc.dataset.act = 'inc'; inc.dataset.id = id;
		inc.setAttribute('aria-label', 'Add one ' + name);
		inc.textContent = '+';
		if (qty >= MAX_QTY) inc.disabled = true;
		wrap.appendChild(dec); wrap.appendChild(val); wrap.appendChild(inc);
		return wrap;
	}

	function renderCards() {
		productOrder.forEach(function (id) {
			var p = products[id], qty = basket[id] || 0, slot = p.control;
			slot.textContent = '';
			p.el.classList.toggle('in-basket', qty > 0);
			if (qty === 0) {
				var add = document.createElement('button');
				add.type = 'button';
				add.className = 'btn btn-outline add-btn';
				add.dataset.act = 'inc'; add.dataset.id = id;
				add.textContent = 'Add to basket';
				slot.appendChild(add);
			} else {
				slot.appendChild(stepper(id, p.name, qty));
			}
		});
	}

	function renderBar(t, r) {
		var bar = $('basket-bar');
		bar.hidden = t.items === 0;
		document.body.classList.toggle('has-basket', t.items > 0);
		$('basket-bar-total').textContent = naira(t.total);
		$('basket-bar-count').textContent = plural(t.items, 'item', 'items');
		$('basket-bar-status').textContent = r.ok ? 'Free delivery included' : r.message;
		bar.classList.toggle('is-ready', r.ok);
		// The bar's height changes with the status message; publish it so the
		// WhatsApp button can sit just above it instead of underneath.
		document.body.style.setProperty('--basket-bar-h', bar.offsetHeight + 'px');
	}

	function renderDialog(t, r) {
		var list = $('basket-lines');
		list.textContent = '';
		lines().forEach(function (l) {
			var li = document.createElement('li');
			var name = document.createElement('span');
			name.className = 'basket-line__name';
			name.textContent = l.name;
			var unit = document.createElement('small');
			unit.textContent = naira(l.price) + ' each';
			name.appendChild(document.createElement('br'));
			name.appendChild(unit);
			var total = document.createElement('strong');
			total.className = 'basket-line__total';
			total.textContent = naira(l.total);
			var remove = document.createElement('button');
			remove.type = 'button'; remove.className = 'basket-line__remove';
			remove.dataset.act = 'remove'; remove.dataset.id = l.id;
			remove.textContent = 'Remove';
			remove.setAttribute('aria-label', 'Remove ' + l.name + ' from basket');
			li.appendChild(name);
			li.appendChild(stepper(l.id, l.name, l.qty));
			li.appendChild(total);
			li.appendChild(remove);
			list.appendChild(li);
		});

		$('basket-empty').hidden = t.items > 0;
		$('basket-status').textContent = r.message;
		$('basket-total').textContent = naira(t.total);
		$('basket-form').hidden = t.items === 0;

		var pay = $('basket-pay');
		pay.disabled = !r.ok || busy;
		if (busy) pay.textContent = 'Opening secure checkout…';
		else pay.textContent = paystackKey() ? 'Pay ' + naira(t.total) + ' securely' : 'Send order on WhatsApp';
		$('basket-fineprint').textContent = paystackKey()
			? 'You’ll pay on Paystack’s secure checkout. Your order details are sent with your payment.'
			: 'Online payment is being set up. For now, your order opens in WhatsApp so we can confirm it with you.';
	}

	/* Header basket button (every page): shows the item count. */
	function setHeaderCount(n) {
		Array.prototype.forEach.call(document.querySelectorAll('[data-basket-link]'), function (a) {
			var c = a.querySelector('.header-basket__count');
			if (c) { c.textContent = n; c.hidden = n === 0; }
			a.setAttribute('aria-label', 'Basket, ' + plural(n, 'item', 'items'));
		});
	}

	/* Count straight from storage, for pages without the product list. */
	function storedCount() {
		var n = 0;
		try {
			var saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
			Object.keys(saved).forEach(function (id) {
				var q = parseInt(saved[id], 10);
				if (q > 0) n += Math.min(q, MAX_QTY);
			});
		} catch (e) { /* ignore */ }
		return n;
	}

	function render() {
		var t = totals(), r = rule(t);
		setHeaderCount(t.items);
		renderCards();
		renderBar(t, r);
		renderDialog(t, r);
	}

	/* ---------- dialog ---------- */

	function openDialog() {
		var d = $('basket-dialog');
		if (d.open) return;
		if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
	}

	function closeDialog() {
		var d = $('basket-dialog');
		if (!d.open) return;
		if (typeof d.close === 'function') d.close(); else d.removeAttribute('open');
	}

	function showView(done) {
		$('basket-view-cart').hidden = done;
		$('basket-view-done').hidden = !done;
	}

	function formMsg(text) { $('basket-form-msg').textContent = text || ''; }

	/* ---------- checkout ---------- */

	function paystackKey() {
		return ($('basket-dialog').getAttribute('data-paystack-key') || '').trim();
	}

	function customer() {
		var f = $('basket-form');
		return {
			name: f.name.value.trim(),
			email: f.email.value.trim(),
			phone: f.phone.value.trim(),
			address: f.address.value.trim(),
			state: f.state.value,
			notes: f.notes.value.trim()
		};
	}

	function orderText(ls) {
		return ls.map(function (l) { return l.qty + ' x ' + l.name; }).join(', ');
	}

	function loadPaystack() {
		return new Promise(function (resolve, reject) {
			if (window.PaystackPop) return resolve();
			var s = document.createElement('script');
			s.src = PAYSTACK_SRC;
			s.onload = function () { window.PaystackPop ? resolve() : reject(); };
			s.onerror = reject;
			document.head.appendChild(s);
		});
	}

	function setBusy(b) { busy = b; render(); }

	function payWithPaystack(c, t) {
		var ls = lines();
		var ref = 'CNC-' + Date.now().toString(36).toUpperCase() + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();
		setBusy(true);
		loadPaystack().then(function () {
			var handler = window.PaystackPop.setup({
				key: paystackKey(),
				email: c.email,
				amount: t.total * 100, // kobo
				currency: 'NGN',
				ref: ref,
				metadata: {
					custom_fields: [
						{ display_name: 'Customer name', variable_name: 'customer_name', value: c.name },
						{ display_name: 'Phone', variable_name: 'phone', value: c.phone },
						{ display_name: 'Delivery address', variable_name: 'delivery_address', value: c.address },
						{ display_name: 'State', variable_name: 'state', value: c.state },
						{ display_name: 'Order', variable_name: 'order_items', value: orderText(ls) },
						{ display_name: 'Notes', variable_name: 'notes', value: c.notes || '-' }
					],
					items: ls.map(function (l) { return { id: l.id, qty: l.qty, unit_price: l.price }; })
				},
				callback: function (response) {
					busy = false;
					basket = {};
					save();
					render();
					$('basket-ref').textContent = response.reference || ref;
					showView(true);
					openDialog();
				},
				onClose: function () {
					setBusy(false);
					openDialog();
					formMsg('Payment was not completed. Your basket is saved, so you can try again.');
				}
			});
			// Paystack's popup must sit above everything, so the modal basket
			// (which lives in the browser's top layer) has to close first.
			closeDialog();
			handler.openIframe();
		}).catch(function () {
			setBusy(false);
			formMsg('Secure checkout could not load. Check your connection and try again, or order on WhatsApp.');
		});
	}

	function sendToWhatsApp(c, t) {
		var ls = lines();
		var text = 'Hello CNC, I’d like to order:\n' +
			ls.map(function (l) { return '- ' + l.qty + ' x ' + l.name + ': ' + naira(l.total); }).join('\n') +
			'\n\nTotal: ' + naira(t.total) + ' (free delivery)' +
			'\n\nName: ' + c.name +
			'\nPhone: ' + c.phone +
			'\nEmail: ' + c.email +
			'\nAddress: ' + c.address + ', ' + c.state +
			(c.notes ? '\nNotes: ' + c.notes : '');
		window.open('https://wa.me/' + WHATSAPP_NUMBER + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
	}

	function onSubmit(e) {
		e.preventDefault();
		formMsg('');
		if (busy) return;
		var t = totals(), r = rule(t);
		if (!r.ok) { formMsg(r.message); return; }
		var c = customer();
		if (paystackKey()) payWithPaystack(c, t); else sendToWhatsApp(c, t);
	}

	/* ---------- wiring ---------- */

	function init() {
		var cards = document.querySelectorAll('.card.product[data-id]');
		if (!cards.length || !$('basket-dialog')) {
			// Not the shop page: the header button just links to shop.html#basket.
			setHeaderCount(storedCount());
			return;
		}

		Array.prototype.forEach.call(cards, function (el) {
			var id = el.dataset.id;
			var price = parseInt(el.dataset.price, 10);
			if (!id || !(price > 0) || ['tea', 'food', 'bundle'].indexOf(el.dataset.group) === -1) return;
			products[id] = {
				el: el,
				name: el.dataset.name,
				group: el.dataset.group,
				price: price,
				control: el.querySelector('.add-control')
			};
			productOrder.push(id);
			var priceEl = el.querySelector('.price');
			if (priceEl) priceEl.textContent = naira(price);
		});

		load();

		document.addEventListener('click', function (e) {
			var btn = e.target.closest('[data-act][data-id]');
			if (!btn) return;
			var id = btn.dataset.id, act = btn.dataset.act, q = basket[id] || 0;
			var scope = btn.closest('#basket-dialog') || products[id] && products[id].el;
			if (act === 'inc') setQty(id, q + 1);
			else if (act === 'dec') setQty(id, q - 1);
			else if (act === 'remove') setQty(id, 0);
			// Re-rendering replaces the buttons, so put keyboard focus back on
			// the equivalent control instead of dropping it to the page.
			if (scope) {
				var next = scope.querySelector('[data-act="' + act + '"][data-id="' + id + '"]:not(:disabled)') ||
					scope.querySelector('[data-id="' + id + '"][data-act]') ||
					(scope.id === 'basket-dialog' ? $('basket-close') : null);
				if (next) next.focus();
			}
		});

		function openBasket() { showView(false); formMsg(''); render(); openDialog(); }
		$('basket-open').addEventListener('click', openBasket);
		Array.prototype.forEach.call(document.querySelectorAll('[data-basket-link]'), function (a) {
			a.addEventListener('click', function (e) { e.preventDefault(); openBasket(); });
		});
		$('basket-close').addEventListener('click', closeDialog);
		$('basket-done-close').addEventListener('click', function () { closeDialog(); showView(false); });
		$('basket-dialog').addEventListener('click', function (e) {
			// Clicks on the ::backdrop report the dialog itself as the target,
			// but so do clicks on its padding, so check they're really outside.
			if (e.target !== e.currentTarget) return;
			var r = e.currentTarget.getBoundingClientRect();
			if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeDialog();
		});
		$('basket-form').addEventListener('submit', onSubmit);

		render();
		// Arriving from another page's header button (shop.html#basket).
		if (location.hash === '#basket') openBasket();
	}

	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
	else init();
})();
