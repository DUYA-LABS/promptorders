# Receiving orders by email

PromptOrders checks one mailbox over IMAP every minute, reads every **unread** message, and marks it read
once it has been stored. Messages it could not store stay unread so nothing is lost.

Use a mailbox that only receives orders (for example `orders@yourcompany.com`), or a folder that a mail
rule fills with orders.

```ini
IMAP_HOST=imap.gmail.com
IMAP_PORT=993
IMAP_USER=orders@yourcompany.com
IMAP_PASSWORD=<app password>
IMAP_MAILBOX=INBOX
IMAP_SECURE=true
```

- **Gmail / Google Workspace**: turn on 2-step verification, then create an app password at
  myaccount.google.com/apppasswords. Host `imap.gmail.com`.
- **Outlook / Microsoft 365**: host `outlook.office365.com`. Many Microsoft 365 tenants disable basic IMAP
  sign-in; if so, forward orders to a mailbox that allows it.
- **Other providers**: use the IMAP host, port 993 and an app password if the provider offers one.

What PromptOrders does with each email:

- each PDF, image, Excel or CSV attachment becomes one document;
- with no such attachment, the email text itself is read as the order;
- signatures, calendar invites and other attachments are ignored;
- the same email arriving twice, or the same file sent again, is recognised and skipped;
- messages that are not orders (newsletters, questions) are listed as "not an order" on the Orders page,
  where you can open them or ask for them to be read again.

You can always drag files, or saved `.eml` emails, onto the Orders page instead.
