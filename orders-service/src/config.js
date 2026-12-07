'use strict';

// All settings come from environment variables, set in the Railway
// dashboard. Secrets (Paystack secret key, email password/API key) must
// only ever live there, never in this repository.

function list(value) {
	return String(value || '').split(',').map(s => s.trim()).filter(Boolean);
}

function loadConfig(env = process.env) {
	const provider = (env.EMAIL_PROVIDER || 'smtp').toLowerCase();
	const config = {
		port: Number(env.PORT) || 8080,
		paystackSecretKey: env.PAYSTACK_SECRET_KEY || '',
		shopUrl: env.SHOP_URL || 'https://www.citadelnutritionconsult.com/shop.html',
		orderEmailTo: list(env.ORDER_EMAIL_TO || 'orders@citadelnutritionconsult.com'),
		mailFrom: env.MAIL_FROM || 'no-reply@citadelnutritionconsult.com',
		mailFromName: env.MAIL_FROM_NAME || 'CNC Smartfoods Orders',
		// Where processed orders are remembered: a Railway volume mount path.
		stateDir: env.STATE_DIR || '',
		pollEnabled: (env.POLL_ENABLED || 'true') !== 'false',
		pollIntervalMs: Math.max(30, Number(env.POLL_INTERVAL_SECONDS) || 120) * 1000,
		pollInitialDelayMs: 10 * 1000,
		pollOverlapMs: (Number(env.POLL_OVERLAP_HOURS) || 2) * 3600 * 1000,
		firstRunLookbackMs: (Number(env.FIRST_RUN_LOOKBACK_HOURS) || 24) * 3600 * 1000,
		email: {
			provider,
			smtp: {
				host: env.SMTP_HOST || 'mail.citadelnutritionconsult.com',
				port: Number(env.SMTP_PORT) || 465,
				secure: (env.SMTP_SECURE || (Number(env.SMTP_PORT || 465) === 465 ? 'true' : 'false')) === 'true',
				user: env.SMTP_USER || env.MAIL_FROM || 'no-reply@citadelnutritionconsult.com',
				pass: env.SMTP_PASS || ''
			},
			brevoApiKey: env.BREVO_API_KEY || ''
		}
	};

	const missing = [];
	if (!config.paystackSecretKey) missing.push('PAYSTACK_SECRET_KEY');
	else if (!/^sk_(live|test)_/.test(config.paystackSecretKey)) missing.push('PAYSTACK_SECRET_KEY (must start with sk_live_ or sk_test_)');
	if (!config.orderEmailTo.length) missing.push('ORDER_EMAIL_TO');
	if (provider === 'smtp' && !config.email.smtp.pass) missing.push('SMTP_PASS');
	if (provider === 'brevo' && !config.email.brevoApiKey) missing.push('BREVO_API_KEY');
	if (provider !== 'smtp' && provider !== 'brevo') missing.push('EMAIL_PROVIDER (use "smtp" or "brevo")');

	return { config, missing };
}

module.exports = { loadConfig };
