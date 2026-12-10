# Installing and updating Solara (for the owner)

Two things are installed: the **Solara program** and the **Chrome helper** (the extension that fills the government portals).
The helper is not in the Chrome Web Store; it comes inside the Solara installer and Chrome loads it from there.

## First time

1. Download `Solara Setup <version>.exe` from the link you were sent.
2. Double-click it. If Windows says "Windows protected your PC": **More info → Run anyway** (the installer is not code-signed).
3. Next → Next → Install. Solara opens in its own window (the first start takes up to a minute).
4. Open `solara.env` (Solara menu → *Open the data folder*) and add your settings, one per line, then close and reopen Solara:
   ```
   GEMINI_API_KEY=...
   SOLARA_VENDOR_NAME=...
   SOLARA_DEFAULT_EMAIL=...
   SOLARA_SITE_VISITOR_PHONE=...
   ```
5. Add the Chrome helper (once):
   1. In **Google Chrome** open `chrome://extensions` and turn on **Developer mode** (top right).
   2. In Solara: menu → *Show the Chrome helper folder*. Keep that window open.
   3. In Chrome press **Load unpacked** and choose that folder. "Solara co-pilot" appears.
   4. Pin it (puzzle-piece icon → pin).
   5. Open Solara **in that Chrome** (`http://127.0.0.1:8900`) → account menu (top right) → **Connect the Chrome extension**.
6. Chrome may say "Disable developer mode extensions" each time it starts. Press the **X** / *Cancel*; do not press Disable.

## Every update (the program and the helper together)

1. Close Solara.
2. Download the new `Solara Setup <version>.exe` and run it. It installs over the old one; **customers, documents and settings are kept** (they live in `%APPDATA%\Solara\data`).
3. In Chrome open `chrome://extensions` and press the **circular arrow (reload)** on "Solara co-pilot". The version shown there is the new one.
4. Press **F5** on any open portal page.

That is all: there is no separate download for the helper.

## If something does not work

- Nothing appears after opening Solara: wait a minute and look for the Solara icon in the taskbar; close any other Solara first.
- The helper shows "no key" or cannot reach Solara: open Solara in Chrome and press **Connect the Chrome extension** again.
- Logs are in `%APPDATA%\Solara\data\logs`; send the newest file to the developer.
