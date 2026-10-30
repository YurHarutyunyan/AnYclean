# Owner alerts by Telegram

The server sends the owner a short Telegram message when something needs attention:

- a cleaner application was submitted ("New cleaner application: Anna, Kentron, phone ends ...123, 3 waiting"),
- an order needs a dispatcher (the search found nobody, or the assigned cleaner cancelled),
- a client opened a dispute,
- a cleaner asked for a payout.

Each message has a link to the right page of the panel (`PUBLIC_URL` + `/admin/...`). Messages carry no personal data
beyond a first name, a district and the last 3 numerals of a phone number. At most 20 messages go out per minute (the
last one says that more are held back). A failed send is only logged (without the token) and never breaks the request.

## Set it up (5 minutes)

1. In Telegram open [@BotFather](https://t.me/BotFather), send `/newbot`, choose a name and a username ending in `bot`.
   BotFather answers with the **token** (`123456:ABC...`). Keep it secret.
2. Open your new bot and press **Start** (a bot can't write to you before you do). For a group: add the bot to the group
   and write a message there.
3. Find the **chat id**: open `https://api.telegram.org/bot<TOKEN>/getUpdates` in a browser (with your token) and read
   `"chat":{"id":123456789,...}`. A group's id is negative (`-100...`). If the list is empty, write to the bot again.
4. Set both in the server's `.env` (see `deploy/.env.example`) and restart:

   ```
   ALERT_TELEGRAM_BOT_TOKEN=123456:ABC...
   ALERT_TELEGRAM_CHAT_ID=123456789
   ```

Without them nothing is sent; each alert is only written to the server log as one line.

This bot is separate from the sign-in code gateway (`TELEGRAM_GATEWAY_TOKEN`, `docs/telegram-gateway.md`).
