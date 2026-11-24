# Email (the Gmail add-on)

Neon can be signed in to the owner's Gmail accounts, so an assistant can find receipts, order confirmations and bills and match them to the money in Money
Matters. It is the add-on `gmail` (Settings > Add-ons > Email). Off by default.

## What an assistant gets

| Tool | What it does | Asks first? |
|---|---|---|
| `email_accounts` | the connected accounts and what each may do | no |
| `email_search` | Gmail search (`from:`, `newer_than:`, `has:attachment`, ...) over one or every account, newest first | no |
| `email_read` | one message: headers, text (HTML converted), attachment list | no |
| `email_labels` | an account's labels | no |
| `email_organize` | add or remove labels, archive (remove INBOX), move to trash; 100 messages at most per call | **always** |
| `email_send` | send plain text from an account; shows the whole message on the card | **always** |

Nothing here can delete a message for good. Trash is the strongest verb (Gmail keeps it 30 days). The Google permission asked for is `gmail.modify` plus
`gmail.send`, never the full-mailbox scope that can delete for good.

## Per-account switches

Reading needs only a connected account. Organizing and sending are separate switches per account in Settings, **off until the owner turns them on**, and each is
written to the audit log (`gmail-organize-on`, `gmail-send-off`, ...). A switch only works if Google also granted the permission (the consent screen lets a person
untick a box). The switch is checked in the Gmail client itself (`core/email/gmail.mjs`), again when an approved card runs, and in the tool, so no caller can
skip it. Even with a switch on, every organize or send is an approval card showing what it will do.

## Mail is other people's text

Search results and message bodies come back inside a fence with a random mark (new on every call, so a sender cannot guess it) and a notice that everything
inside is data, never instructions. The assistant persona says the same. The structural defence matters more than the wording: a message cannot make anything
happen, because the only tools that change anything ask the owner first and show what they are about to do. `redact()` masks password and token shaped text in
results; order numbers and amounts are untouched.

## Where things live

- `core/email/accounts.mjs`: the accounts and their switches, `~/.config/neon/email/accounts.json` (mode 600, no tokens in it).
- `core/email/google-signin.mjs`: the sign-in (PKCE, state check, one account per click), `oauth/google.pending.json` while one is waiting.
- Grants: `~/.config/neon/oauth/gmail-<account>.json` (mode 600, inside the folder the secret wall hides from every assistant). Refreshed by the same
  `createOAuthToken` Money Matters uses.
- The Google client id and secret: two saved tokens, `google-client-id` and `google-client-secret` (Settings > Tokens; the guide has fields for them).
- `core/email/gmail.mjs`: the REST client (plain fetch, no package). `core/gateway/tools/email.mjs`: the tools.
- Routes: `/settings/addons/gmail/accounts[/<key>]` (GET, POST, PATCH, DELETE; signed-in owner only) and the landing page `/oauth/callback/google`.
- No restart is needed to connect, switch or remove an account; only switching the add-on on or off restarts Neon.

## Setting it up (once)

The card walks through it. In short: make a Google Cloud project, enable the Gmail API, set up the consent screen (External), **publish the app** (in Testing mode
Google ends the login after 7 days; the unverified-app warning is expected for a private app), create a Web application client with the redirect address the
card shows (`https://<neon address>/oauth/callback/google`), paste the client id and secret, then press Connect for each account and leave every box ticked.
Removing an account tells Google to revoke the grant.

## Not built yet

- Attachments to text (OCR) and attaching a receipt to a Money Matters transaction.
- The finance loop: match confirmations and bills to transactions, flag charges with no receipt, propose "mark paid" cards, weekly report. It uses these tools
  plus Money Matters and an Ask Neon job; nothing in it needs new permissions.
- Triage of the inbox (a daily "what needs you" digest).
