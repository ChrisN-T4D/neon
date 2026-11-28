# Phone module

Your Android phone as one of Neon's devices. The phone gateway (this folder) is the phone's own secure link: it pairs the phone with a
one-time code (the phone keeps its key in Android's Keystore), applies the phone's tool tiers and the on-phone tap-to-confirm, and offers
Neon the phone's tools over MCP. Neon adds its own walls on top (for example: notifications, clipboard and the screen are private-model only).

What it gives Neon: `phone_notify`, `phone_speak`, `phone_ring`, `phone_torch`, `phone_launch_app`, `phone_set_timer`, `phone_set_alarm`, `phone_battery`, `phone_location`,
`phone_clipboard_get`, `phone_read_notifications`. Approval cards also appear on the phone as notifications (quick cards can be approved
from the notification; others open on the phone first), scheduled-job alerts arrive there, and the phone app asks Neon questions in the
same conversation as the desktop.

## Set up
1. Switch the Phone module on (`./neon addons`) and give it an address, like `phone.home.arpa`, that the phone can reach (your network
   or a VPN such as Tailscale). Then `./neon up`.
2. Install the Neon phone app on the phone (see "The app" below).
3. In Neon: Settings > Devices > Pair your phone > Make a phone code. In the app, open Pair and enter the gateway address and the code
   within 5 minutes.

Traefik sends only `/pair` and `/device` on the phone address to the gateway; Neon reaches the tools and the admin route inside the stack.

## Optional
- Voice input: a Wyoming (faster-whisper) server. Set `WHISPER_HOST` (and `WHISPER_PORT`, default 10301) in `.env`, then `./neon up`.
- Spoken answers: an ElevenLabs key file at `/data/config/elevenlabs.key` in the gateway's volume. Without it the app uses the phone's own voice.

## The app
In Neon the Phone add-on's card (Settings > Add-ons > Set up) offers the app for download, with a link you can copy and send to yourself, the side-loading steps, a place to enter a gateway you already run, and a Test connection button. Neon serves the file `neon-phone.apk` from the `downloads/` folder of the install (mounted at `/run/neon-apk`); put the APK you build there. The app carries no install's addresses (build without `NEON_APP_ENV`; `build.sh`/`release.sh` say which they did): on first start it asks for Neon's address, looks up Neon's sign-in server (its `/auth/login` redirect) and shows it to keep or correct, and a sign-in page from any other server is asked about before it opens in the app. Settings > Change Neon server asks again.

The Android app's source is in `android/` (Kotlin, package `app.neon.phone`). Build it with `android/build.sh` (Docker, no Android Studio
needed; the APK lands in `android/app/build/outputs/apk/debug/`), install it on the phone, and pair it from Settings > Devices. Pairing gives
the app Neon's address and the phone gateway's routes, so nothing about your install is built into the app. Not yet tested on a real phone.
