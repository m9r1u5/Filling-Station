# Filling Station

Live screen for the oil filling station: **20 L pails** and **210 L drums** filled on the scale with the **ZM510** indicator. It counts every container filled, records each fill weight against the fill weight set on the ZM510, and has a **Fault finding** screen for the phone.

**Read only.** Nothing is ever changed on the ZM510 – no zero, no tare, no setpoints, no calibration. The only thing ever sent to it is the standard SMA weight request (`<LF>W<CR>`), and only when the indicator doesn't send the weight by itself.

## What it does

* **Station** – a drawing of the filling station (rollers, scale section, lance, control box and ZM510). Pick **20 L pail** or **210 L drum** and type the product and batch. The container on the scale fills up in the drawing as the weight rises, the lance goes down into the bung, the green button lights while filling and the red one when full. Next to it: the weight as on the ZM510 (gross / net, centre of zero, motion), the fill state (*Scale empty → Ready to fill → Filling 62 % → Full ✔ / UNDER / OVER*) with flow in kg/min and time left, today's count of pails and drums with kg and litres, and the last fills.
* **Fills** – every fill: time, container, product, batch, net weight, fill weight, difference, OK / UNDER / OVER, fill time. Pick any dates, filter by container or product. Totals per container and per product, day by day. Export to Excel (CSV), Print / PDF, or share as a message. Tap a fill to add a note; a test fill can be crossed out (admin password) so it isn't counted.
* **Fault finding** – checks step by step where the problem is (phone → PC program → ZM510 connection → data arriving → weight understood → indicator status → zero → steady), with what to check at each step. Live numbers from the indicator, today's filling checks (fills running heavy or light, slow fills, wide spread), the exact lines the ZM510 sends, and a ZM510 quick guide (finding its IP address, error messages, keys).

### How a fill is recognised

The PC program watches the weight for steady readings (inside 0.1 kg for 1.5 s):

1. A steady rise smaller than 60 % of the selected container's fill weight is a container being put on (or the ZM510 being tared) – that becomes the starting point.
2. A steady rise of at least 60 % is a **fill**: net = full weight − starting point. It is compared with the fill weight: OK, UNDER or OVER.
3. If the weight rises again before the container comes off (topped up), the same fill is updated.
4. A big drop means the container was taken off – ready for the next one.

It works whether the ZM510 shows gross or net. If a drum is filled while *20 L pail* is selected (or the other way round) it is recorded as the container that matches the weight, with a warning.
If the ZM510 is set to send a ticket when **PRINT** is pressed (Chan / Trans / Gross / Tare / Net), Settings → *Record fills from* can use that ticket instead.

Fill weights (net, the same as set on the ZM510), the ± allowed, oil density (for litres) and these limits are in ⚙ **Settings**.

## How it fits together

```
 ZM510 ──Ethernet──► network switch ──► PC: FillingBridge.exe ──network/Wi-Fi──► Phones: Filling Station app
                                         (screen on the PC, records every fill)
```

The PC program reads the ZM510, records the fills and serves the screen – on the PC itself (it opens in the browser) and on phones. **Fills are only recorded while FillingBridge.exe is running**, so put it in the PC's start-up folder.

## 1. The ZM510's Ethernet port (once, by the scale company)

The ZM510 is sealed, so its communication set-up is done by the scale service company. Ask them to set the Ethernet port as a **TCP server socket** that either:

* sends the **weight continuously**, or
* answers **SMA** weight requests,

and to tell you the **port number**. Find the IP address yourself: hold **SETUP**, password **111**, **About → Enet** (shown in the app under Fault finding → ZM510 quick guide).
An RS232 serial port on the ZM510 to a COM port on the PC also works (Settings → More connection settings).

## 2. PC program

1. Download **FillingBridge.exe** from the [latest release](../../releases/latest) into a folder, e.g. `C:\FillingStation`.
2. Double-click it. With nothing set up it runs in **demo mode** (made-up weights and 6 weeks of made-up fills) and opens the screen in your browser.
3. Open ⚙ **Settings**. The first time it asks you to **create an admin password** – from then on Settings always asks for it, on the PC and on every phone.
4. Type the ZM510's **IP address** and **port**, press **Test** (it listens for 4 seconds and shows what the indicator sends), then **Save & connect**.
5. When Windows Firewall asks, tick **Private networks** and **Allow**, otherwise phones can't connect.
6. The Filling Station window shows the address for the phones, e.g. `http://192.168.1.20:8093`.
7. Put a shortcut to FillingBridge.exe in `shell:startup` so it starts with the PC.

Everything is kept next to the exe: `filling.json` (settings), `admin.json` (admin password, hashed) and the `data` folder (one file of fills per month, and what is being filled now). Back up the `data` folder now and then. Demo fills are kept separately in `data-demo` and never mix with the real records.

**Admin password:** protects Settings and crossing out fills, everywhere. It can only be created on the PC. 5 wrong tries locks that device out for 5 minutes. Forgot it? Close FillingBridge.exe, delete `admin.json` next to the exe and start it again.

**Update** in Settings (or pressing U in the Filling Station window) downloads the newest version and restarts by itself – settings and records are kept.

## 3. Phones

* **Android:** install **FillingStation.apk** from the [latest release](../../releases/latest). Open ⚙ Settings, type the PC address (e.g. `192.168.1.20:8093`), **Test connection**, **Save**.
* **iPhone:** in Safari open the PC address, then Share → **Add to Home Screen**.
* **Demo mode** in Settings shows made-up data without a PC.
* **Update** in Settings downloads the newest APK.

## Building

Every push to `main` builds the APK and the exe with GitHub Actions and publishes them as a release (`.github/workflows/build.yml`). The APK is always signed with `app/signing/debug.keystore`, so updates install over the old app.

* `bridge/` – the PC program (C#, .NET 8): `Reader.cs` reads the ZM510, `Fills.cs` recognises and stores fills, `WebServer.cs` serves the screen and the data.
* `app/www/` – the screen (same files on the PC and in the APK). `filllogic.js` has the same fill rules as `Fills.cs`, for the phone's demo mode.
