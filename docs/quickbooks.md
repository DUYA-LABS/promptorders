# QuickBooks Online

PromptOrders creates each approved order in QuickBooks Online as an **Estimate** (recommended: most
distributors on QuickBooks Online use estimates as sales orders, because QuickBooks Online has no
sales-order record) or as an **Invoice**. Choose in Settings.

## 1. Create your Intuit app (free, about 10 minutes)

Each installation uses its own Intuit app, so your keys stay yours.

1. Sign in at https://developer.intuit.com and create an app for **QuickBooks Online and Payments**
   with the **Accounting** scope (`com.intuit.quickbooks.accounting`).
2. Under **Keys & credentials** (Development), copy the Client ID and Client Secret.
3. Add the redirect URI exactly as PromptOrders will use it, for example
   `http://localhost:3000/api/connectors/qbo/callback` (or your own `https://.../api/connectors/qbo/callback`).
4. Put them in `.env`:

```ini
QBO_CLIENT_ID=...
QBO_CLIENT_SECRET=...
QBO_REDIRECT_URI=http://localhost:3000/api/connectors/qbo/callback
QBO_ENVIRONMENT=sandbox
```

Intuit gives every developer a free **sandbox company** to test with. For your real company, complete
Intuit's production checklist for the app, use the production keys, and set `QBO_ENVIRONMENT=production`.
Intuit requires production redirect URIs to use HTTPS.

## 2. Connect

Restart PromptOrders, sign in as the owner, open **Settings → Connect QuickBooks**, and approve access.
Then press **Sync products and customers**: items are linked to your catalogue by SKU (or name),
customers by name, and customer email addresses are added so orders are recognised.

## 3. Send orders

Choose **QuickBooks Online** under "Where approved orders go". Each approved order becomes an
Estimate/Invoice with:

- the customer and delivery address;
- one line per product, at the **price in your catalogue**;
- the customer's PO number in the memo and private note.

If an item or customer is not linked to QuickBooks yet, the order shows "Send failed" with the reason;
sync, then press **Try sending again**. Every send uses a fixed request id, so a retry after a timeout
never creates a second estimate.

Connection tokens are stored encrypted with your `SECRET_KEY`. If you change `SECRET_KEY`, connect
QuickBooks again.
