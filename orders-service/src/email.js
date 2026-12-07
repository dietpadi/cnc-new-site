'use strict';

const naira = n => '₦' + Number(n).toLocaleString('en-NG');
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderOrderEmail(order) {
	const flagged = order.issues.length > 0;
	const subject = (flagged ? '⚠️ CHECK BEFORE SHIPPING: order ' : '✅ New paid order ') +
		order.reference + ' · ' + naira(order.paid) + (flagged ? '' : ' (amount verified)');

	const c = order.customer;
	const when = order.paidAt ? new Date(order.paidAt).toLocaleString('en-GB', { timeZone: 'Africa/Lagos', dateStyle: 'medium', timeStyle: 'short' }) + ' (Lagos time)' : '';

	const text = [
		flagged ? 'CHECK BEFORE SHIPPING:\n' + order.issues.map(i => '  ! ' + i).join('\n') + '\n' : 'Amount verified against shop prices.\n',
		'PACK:',
		...(order.lines.length
			? order.lines.map(l => '  [ ] ' + l.qty + ' x ' + l.name + (l.total != null ? '   ' + naira(l.total) : ''))
			: ['  (no item list - customer\'s order text: ' + (order.orderText || 'none') + ')']),
		'',
		'Paid: ' + naira(order.paid) + (order.expected != null ? '   Items total: ' + naira(order.expected) : ''),
		'',
		'DELIVER TO:',
		'  ' + c.name,
		'  ' + c.phone + (c.email ? ' · ' + c.email : ''),
		'  ' + c.address + (c.state ? ', ' + c.state : ''),
		c.notes ? '  Notes: ' + c.notes : '',
		'',
		'Paystack reference: ' + order.reference + (when ? '\nPaid: ' + when : ''),
		'Delivery is free (included in prices).'
	].filter(l => l !== null).join('\n');

	const rows = order.lines.map(l =>
		'<tr><td style="padding:8px 6px;border-bottom:1px solid #e3e1d3;font-size:18px;">☐</td>' +
		'<td style="padding:8px 6px;border-bottom:1px solid #e3e1d3;"><strong>' + l.qty + ' ×</strong> ' + esc(l.name) + '</td>' +
		'<td style="padding:8px 6px;border-bottom:1px solid #e3e1d3;text-align:right;white-space:nowrap;">' + (l.total != null ? naira(l.total) : '') + '</td></tr>'
	).join('');

	const html = '<!doctype html><html><body style="margin:0;background:#f4f3ea;font-family:Arial,Helvetica,sans-serif;color:#191f17;">' +
		'<div style="max-width:560px;margin:0 auto;padding:20px;">' +
		(flagged
			? '<div style="background:#fbe8d2;border:1px solid #c97a2e;border-radius:10px;padding:12px 14px;margin-bottom:16px;"><strong style="color:#7a4410;">Check before shipping</strong><ul style="margin:8px 0 0;padding-left:18px;color:#7a4410;">' + order.issues.map(i => '<li>' + esc(i) + '</li>').join('') + '</ul></div>'
			: '<div style="background:#e8ecda;border-radius:10px;padding:10px 14px;margin-bottom:16px;color:#47523f;">✅ Paid, and the amount matches the shop prices. Ready to pack.</div>') +
		'<div style="background:#fff;border:1px solid #e3e1d3;border-radius:14px;padding:18px;">' +
		'<h2 style="margin:0 0 4px;font-size:20px;">Pack</h2>' +
		(order.lines.length
			? '<table style="width:100%;border-collapse:collapse;font-size:15px;">' + rows + '</table>'
			: '<p>No item list attached. Customer\'s order text: ' + esc(order.orderText || 'none') + '</p>') +
		'<p style="margin:12px 0 0;font-size:15px;"><strong>Paid: ' + naira(order.paid) + '</strong>' + (order.expected != null ? ' &nbsp;·&nbsp; Items total: ' + naira(order.expected) : '') + '</p>' +
		'<h2 style="margin:20px 0 4px;font-size:20px;">Deliver to</h2>' +
		'<p style="margin:0;font-size:15px;line-height:1.5;"><strong>' + esc(c.name) + '</strong><br>' +
		'<a href="tel:' + esc(c.phone.replace(/[^0-9+]/g, '')) + '">' + esc(c.phone) + '</a>' + (c.email ? ' · <a href="mailto:' + esc(c.email) + '">' + esc(c.email) + '</a>' : '') + '<br>' +
		esc(c.address) + (c.state ? ', <strong>' + esc(c.state) + '</strong>' : '') +
		(c.notes ? '<br><em>Notes: ' + esc(c.notes) + '</em>' : '') + '</p>' +
		'</div>' +
		'<p style="font-size:12px;color:#47523f;margin:14px 4px 0;">Paystack reference: <strong>' + esc(order.reference) + '</strong>' + (when ? ' · Paid ' + esc(when) : '') + '<br>Delivery is free (included in prices). Reply to this email to contact the customer.</p>' +
		'</div></body></html>';

	return { subject, text, html };
}

function createMailer(config, fetchImpl = fetch) {
	const from = { name: config.mailFromName, email: config.mailFrom };

	if (config.email.provider === 'brevo') {
		return async function send({ subject, text, html, replyTo }) {
			const res = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
				method: 'POST',
				headers: { 'api-key': config.email.brevoApiKey, 'content-type': 'application/json', accept: 'application/json' },
				body: JSON.stringify({
					sender: from,
					to: config.orderEmailTo.map(email => ({ email })),
					replyTo: replyTo ? { email: replyTo } : undefined,
					subject, textContent: text, htmlContent: html
				})
			});
			if (!res.ok) throw new Error('Brevo send failed: HTTP ' + res.status + ' ' + (await res.text().catch(() => '')));
		};
	}

	const nodemailer = require('nodemailer');
	const s = config.email.smtp;
	const transport = nodemailer.createTransport({
		host: s.host, port: s.port, secure: s.secure,
		auth: { user: s.user, pass: s.pass },
		connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 20000
	});
	return async function send({ subject, text, html, replyTo }) {
		await transport.sendMail({
			from: { name: from.name, address: from.email },
			to: config.orderEmailTo,
			replyTo: replyTo || undefined,
			subject, text, html
		});
	};
}

module.exports = { renderOrderEmail, createMailer };
