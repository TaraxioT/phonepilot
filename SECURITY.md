# Security

Phonepilot controls real phones, so security reports matter a lot. Please **don't open a public issue** for one.
Report it privately through GitHub's [private vulnerability reporting](../../security/advisories/new) instead, with
the steps to reproduce it and what an attacker could do. You'll get an answer within a few days.

## What protects your Phonepilot

| Who | How they're checked |
|---|---|
| You, in the browser | Cloudflare Access in front of the website; the Worker validates the Access token (audience, issuer, expiry, signature) on every `/api` request |
| Each phone app | A phone token issued at pairing, stored hashed in D1 |
| Each Keyboard | A bridge token set during setup over USB or Bluetooth |
| The AI runner | The internal token (`INTERNAL_TOKEN` secret; `~/.config/phonepilot/internal-token` on your computer, mode `0600`) |
| Your Claude login | Never leaves your computer; the hub holds no Claude credential and no API key |
| Phone unlock codes | Kept only on the Keyboard, typed by it; never sent back to the hub or shown to the AI |

If you think a token leaked: run `phonepilot deploy` after deleting `~/.config/phonepilot/internal-token` to issue a
new internal token, and remove and re-add the phone or Keyboard on the website for theirs.
