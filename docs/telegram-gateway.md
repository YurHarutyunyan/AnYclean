# Telegram sign-in codes (Telegram Gateway)

The app signs people in with a 6-digit code sent to their Telegram. The code is already written
(`server/src/services/verification.ts`); it only needs a token. Without one, the server uses a stand-in:
the code is printed in the server log, and with `npm run dev` (`SHOW_CODES=1`) also shown in the app.

## Turn it on

1. Open **https://gateway.telegram.org** and log in with your Telegram account.
2. Top up the balance (paid per delivered code, about $0.01, in TON through Fragment).
   Codes sent to your own number are free, so you can test first.
3. Open the **API** section of the account and copy the **API token**.
4. Create `server/.env` (git ignores it; never commit the token):
   ```
   TELEGRAM_GATEWAY_TOKEN=<the token>
   ```
5. In `server/`: `npm run dev:telegram`. The log should say **"Sign-in codes are sent through Telegram"**,
   not "No TELEGRAM_GATEWAY_TOKEN: sign-in codes are printed here".
6. Sign in with your own number in the app; the code arrives in Telegram from "Verification Codes".

On the real server, the token goes in the deploy `.env` instead (see `deploy/DEPLOY.md`); leave `SHOW_CODES` empty there.

## Good to know

- Codes only reach numbers that have Telegram. Without Telegram, people can sign up with phone + password
  (the "Sign in with password" link on the sign-in screen). An SMS fallback is backlog item A2.
- If sending fails, the app shows "Couldn't send the code", and the server log has the Gateway's error
  (e.g. low balance or an invalid token).
