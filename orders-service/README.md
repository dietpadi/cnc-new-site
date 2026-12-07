# CNC orders service

Emails a packing slip to **orders@citadelnutritionconsult.com** for every paid shop order, so nobody has to watch the Paystack dashboard.

## How it works

1. A customer pays through the shop basket (`preview/assets/basket.js`). The payment reference starts with `CNC-`.
2. Every 2 minutes, this service asks Paystack's API for successful payments and picks out new `CNC-` ones. Other payments on the same Paystack account are ignored.
3. For each new order it:
   - fetches the transaction from Paystack to confirm it succeeded;
   - recalculates the total from the **live shop page's prices** and compares it with the amount paid;
   - checks the minimum-order rule.
4. It emails a packing slip from **no-reply@citadelnutritionconsult.com**. Replying to the email goes to the customer.
   - Subject `✅ New paid order …`: the amount is verified and the order is ready to pack.
   - Subject `⚠️ CHECK BEFORE SHIPPING …`: something didn't add up, and the email says what. Don't ship until it's resolved.

Emailed orders are recorded on a Railway **volume** (a small storage disk), so a restart or redeploy never sends an order twice and never skips one. If an email fails to send, the order is retried on the next check.

**Why not a Paystack webhook?** The Paystack account's single webhook URL already belongs to another system (`backend-production-ed05…/api/payments/webhook/paystack`), and it must not be changed. A webhook endpoint (`POST /paystack/webhook`, signature-checked) still exists in this service, ready if a webhook is ever pointed here. It shares the same record of emailed orders, so an order is never emailed twice either way.

The website is a separate Railway service and is not affected if this one is down.

## Setup

### 1. Email mailboxes (cPanel)
- **no-reply@citadelnutritionconsult.com** must be a real mailbox, because the service logs in to it to send. Keep its password for step 3.
- **orders@citadelnutritionconsult.com** must exist as a mailbox or a forwarder.

### 2. Railway service
In the website's Railway project, the service is **athletic-alignment**, created from the GitHub repo **dietpadi/cnc-new-site**. Its settings:
- **Root Directory:** `/orders-service`
- **Config-as-code file:** `/orders-service/railway.json`
- **Domain:** `athletic-alignment-production-6e2db38b.up.railway.app` (generated under Networking)

### 3. Variables

| Variable | Value |
|---|---|
| `PAYSTACK_SECRET_KEY` | The Paystack **secret** key, `sk_live_…`. Paste it **only here**. |
| `SMTP_PASS` | The password of the no-reply@ mailbox. |
| `ORDER_EMAIL_TO` | `orders@citadelnutritionconsult.com`. Separate several addresses with commas. |
| `STATE_DIR` | `/data`, the volume's mount path from step 4. |

These have working defaults and only need setting if something changes:
- `POLL_INTERVAL_SECONDS` (`120`)
- `SMTP_HOST` (`mail.citadelnutritionconsult.com`), `SMTP_PORT` (`465`), `SMTP_USER` (no-reply@)
- `MAIL_FROM`, `MAIL_FROM_NAME` (`CNC Smartfoods Orders`)
- `SHOP_URL` (the live shop page, used for prices)
- `FIRST_RUN_LOOKBACK_HOURS` (`24`): how far back the very first check looks.

### 4. Volume
On the service, add a **Volume** with mount path **`/data`**. This is what lets the service remember which orders it has already emailed.

### 5. Check it's running
- Open `https://athletic-alignment-production-6e2db38b.up.railway.app/status`. It should show `"checkingPaystack": true`, `"rememberingOrdersOnDisk": true` and, after the first check, `"lastCheckOk": true`. This page shows no customer data.
- The service's **Logs** should show `Orders service listening…` and `Checking Paystack for new orders every 120s`.

### 6. Test
Place one small real order. Within about 2 minutes, orders@ should receive the `✅ New paid order` email. Refund the test payment in Paystack afterwards.

## If emails don't arrive
- **`/status` shows `lastCheckOk: false`** and the error mentions Paystack: check `PAYSTACK_SECRET_KEY`.
- **Logs show `failed, will retry` with a connection timeout when sending:** Railway may be blocking outgoing email on your plan. Switch to Brevo, which sends over the web instead:
  1. Create a free Brevo account.
  2. Verify **no-reply@citadelnutritionconsult.com** as a sender.
  3. Create an API key.
  4. In Railway, set `EMAIL_PROVIDER` = `brevo` and `BREVO_API_KEY` = that key.
- **Check the spam folder** for the first few emails.

## Development
```
cd orders-service
npm install
npm test
```
The tests use the real `preview/shop.html` for prices, plus a fake Paystack and a fake mailer. They never contact Paystack or send email.
