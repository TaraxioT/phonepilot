# phonepilot

**Leave your phones at home. Use them from anywhere, by hand or with AI.**

This is the setup tool for [Phonepilot](https://github.com/TaraxioT/phonepilot): it builds your own copy, on
your own accounts.

```sh
npx phonepilot
```

It checks your computer, signs you in to Cloudflare in the browser, asks which of your domains the hub should live on
(say `phonepilot.example.com`, or a free `workers.dev` address), and then:

1. creates the database and storage, deploys the hub, and puts a Cloudflare Access sign-in page in front of it;
2. installs the AI (Claude, under your own Claude plan) on your computer as a background service;
3. sets up your **Phonepilot Keyboard** (an ESP32-S3 board): the website installs its firmware over USB in Chrome or
   Edge, so there is no toolchain to install;
4. builds the iPhone and/or Android app with your own signing and installs it on your phone.

| Command | What it does |
|---|---|
| `npx phonepilot` | The whole guided setup |
| `npx phonepilot doctor` | What this computer has, and what's missing |
| `npx phonepilot deploy` | Rebuild and redeploy the hub |
| `npx phonepilot runner [install\|restart\|logs\|status\|uninstall]` | The AI on this computer |
| `npx phonepilot keyboard` | Put the firmware on a Keyboard |
| `npx phonepilot iphone` / `android` | Build and install a phone app |
| `npx phonepilot status` | Where everything stands |

**You need:** macOS or Linux with Node.js 22+ and git, a Cloudflare account, a Claude Pro or Max plan, an ESP32-S3
board per phone, and for the apps Xcode (iPhone) or the Android SDK. The full list is in the
[main README](https://github.com/TaraxioT/phonepilot#what-you-need).

MIT licensed.
