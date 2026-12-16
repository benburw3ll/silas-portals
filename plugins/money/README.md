# money

Adds cash in to the owner's money site from Telegram: send the bot a message that is only a dollar amount, like `$250`, and it is added for today. The first piece of O10 ([ADR-0096](../../docs/adr/0096-a-dollar-amount-in-telegram-is-cash-in.md)). Off until the owner switches it on.

- **Telegram** (no AI):
  - `$250`, `$1,200.50`: the whole message, added as cash in. With any other word, or no dollar sign, it goes to Silas.
  - `/cashin 250` does the same; `/cashin` alone lists the last five sent.
  - Under the reply: **Undo** takes it back. **Try again** shows when the site didn't take it, and sends the same id, so it never counts twice. An amount that a restart of core cut off is finished under its own id when core offers the message again.
  - At most $1,000,000 a message.
- **Action:** `money.recent`, the last amounts with their state and this month's sum of what was sent. Nothing here lets Silas add one.
- **Events:** `money.updated` (retained), for the widget: `{ at }`. Named event (ADR-0026), for other portals, automations and nudges:
  - `money.cashAdded` (not retained), when the site has taken one: `{ id, day, at }`, never the amount.
- **Widget:** `ui/index.tsx`, in the panel family: the month's sum and the last amounts. It only shows.
- **Rail line:** an amount that still waits, else today's cash in, else this month's.
- **Data:** `money_cash_in`, one row per amount sent: cents, currency, day and state (sensitivity: `finance`). Nothing is read from the site.

## Set it up

The connection is one secret, JSON with the site's address and a Cloudflare Access service token for it. The value goes on stdin, never on the command line:

```
cli secrets set money.connection
{"url":"https://<site>","clientId":"<client id>","clientSecret":"<client secret>"}
```

Then switch the portal on: `cli plugins enable money`, or the hub's Portals page.

The site needs one route, `/api/cash-in`, which the token can use and nothing else:

| Call                        | Meaning                                                          |
| --------------------------- | ---------------------------------------------------------------- |
| `POST { id, amount, date }` | Add `amount` whole cents on `date`. The same `id` again is done. |
| `DELETE { id }`             | Take it back. 404 when the site has no such entry.               |

Both answer `{ "ok": true }`. A redirect, a 401, a 403 or a page instead of that answer reads as a refused connection.
