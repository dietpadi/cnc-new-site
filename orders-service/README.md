# CNC orders service

Emails a packing slip to **orders@citadelnutritionconsult.com** for every paid shop order, so nobody has to watch the Paystack dashboard.

## How it works

1. A customer pays through the shop basket (`preview/assets/basket.js`).
2. Paystack calls this service at `POST /paystack/webhook`.
3. The service:
   - checks Paystack's signature, so a forged request is rejected;
   - asks Paystack's API to confirm the payment really succeeded;
   - recalculates the order total from the **live shop page's prices** and compares it with the amount paid;
   - checks the minimum-order rule.
4. It emails a packing slip from **no-reply@citadelnutritionconsult.com**, with the items to pack and the delivery details. Replying to the email goes to the customer.
   - Subject `✅ New paid order …`: the amount is verified and the order is ready to pack.
   - Subject `⚠️ CHECK BEFORE SHIPPING …`: something didn't add up, and the email says what. Don't ship until it's resolved.

Payments that aren't shop orders, such as other Paystack payment pages on the same account, are ignored. If sending the email fails, the service tells Paystack so, and Paystack retries the webhook later.

The website itself is a separate Railway service and is not affected if this one is down.

## One-time setup

### 1. Email mailboxes (cPanel)
- **no-reply@citadelnutritionconsult.com** must be a real mailbox, not just a forwarder, because the service logs in to it to send. Create it under cPanel → Email Accounts, and keep its password for step 3.
- **orders@citadelnutritionconsult.com** must exist as a mailbox or a forwarder, so the emails have somewhere to go.

### 2. Add the service in Railway
1. Open the Railway project that hosts the website.
2. Click **Create** (or **+ New**), choose **GitHub Repo**, and pick **dietpadi/cnc-new-site**.
3. Open the new service, then go to **Settings**:
   - **Source → Root Directory:** `/orders-service`
   - **Config-as-code → Railway config file:** `/orders-service/railway.json`. Without this setting, the new service would try to build the website instead.
   - **Networking → Generate Domain.** Railway gives you an address like `https://something.up.railway.app`.

### 3. Variables (service → **Variables**)

| Variable | Value |
|---|---|
| `PAYSTACK_SECRET_KEY` | Your **secret** key, `sk_live_…`, from Paystack → Settings → API Keys & Webhooks. Paste it **only here**. Never email it or put it in the code. |
| `SMTP_PASS` | The password of the no-reply@ mailbox. |
| `ORDER_EMAIL_TO` | `orders@citadelnutritionconsult.com`. Separate several addresses with commas. |

These have working defaults and only need setting if something changes: `SMTP_HOST` (`mail.citadelnutritionconsult.com`), `SMTP_PORT` (`465`), `SMTP_USER` (`no-reply@citadelnutritionconsult.com`), `MAIL_FROM`, `MAIL_FROM_NAME` (`CNC Smartfoods Orders`), and `SHOP_URL` (the live shop page, used for prices).

After the service deploys, its **Logs** should show:
`Orders service listening on port …, emailing orders@citadelnutritionconsult.com via smtp`.

If a setting is missing, the log names it instead.

### 4. Point Paystack at the service
In Paystack → **Settings → API Keys & Webhooks**, in the **Live** section:

> ⚠️ **First check whether "Live Webhook URL" already has an address in it.** Paystack allows only one per account. If something else, such as another app, already uses it, **don't overwrite it.** Ask for a change so both can work.

If it's empty, enter your Railway address followed by `/paystack/webhook`, for example
`https://something.up.railway.app/paystack/webhook`, and save.

### 5. Test
Place one small real order on the shop. Within a minute, orders@ should receive the `✅ New paid order` email. Refund the test payment in Paystack afterwards.

## If emails don't arrive
- **Service logs show `failed, Paystack will retry` with a connection timeout:** Railway may be blocking outgoing email on your plan. Switch to Brevo, which sends over the web instead:
  1. Create a free Brevo account.
  2. Verify **no-reply@citadelnutritionconsult.com** as a sender.
  3. Create an API key.
  4. In Railway, set `EMAIL_PROVIDER` = `brevo` and `BREVO_API_KEY` = that key.
- **Logs show nothing when an order is paid:** check the webhook URL in Paystack. Paystack's own webhook logs also show its delivery attempts.
- **Check the spam folder** for the first few emails.

## Notes
- Prices are read from the live shop page (`data-price` on each product card), so there is no second price list to keep in sync.
- Duplicate notifications from Paystack are ignored while the service is running. After a restart, a rare duplicate email is possible; it has the same reference, so it's the same order.

## Development
```
cd orders-service
npm install
npm test
```
The tests use the real `preview/shop.html` for prices, plus a fake Paystack and a fake mailer. They never contact Paystack or send email.
