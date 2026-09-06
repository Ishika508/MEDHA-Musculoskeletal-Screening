# MEDHA — AI-Assisted Musculoskeletal Screening

MEDHA is an end-to-end, on-device screening prototype that guides a
patient through **three real measurements** — a knee X-ray, a grip-strength
load cell, and a camera-based mobility test — and fuses them into a
**Low / Moderate / High** risk indication.

> Screening prototype only. Results are **not** a medical diagnosis and
> no diagnostic claim is made anywhere in the system.

---

## What it does

| # | Measurement | Input | Status in code |
|---|-------------|-------|----------------|
| 1 | **Knee X-ray analysis** | X-ray photo | Graded by the real bundled TFLite model (`medha_model.tflite`, LiteRT / ai-edge-litert). No fallback: if the model can't run, MEDHA refuses to invent a result. |
| 2 | **Grip strength** | HX711 load cell + ESP32 | Read in kg on-device (asymmetric filter, 0.1 kg quantisation) and pushed to `/api/grip`. The server only accepts its own latest sensor reading (< 15 s old) — a typed value is always labelled **Manual entry**. |
| 3 | **Functional mobility** | Camera (pose tracking) | Auto-counted 5× sit-to-stand, timed 4 m gait (first-step → last-step), and 10 s postural sway in cm. Repetitions come only from detected movement — there is **no manual counter** and no remote injection. |

The three components are combined into a single report card with the
progress of every step tracked per patient session.

## Honesty-by-design (integrity rules)

These are enforced in code, not just on the UI:

- Real model only — `inference.py` raises instead of guessing
  (`ModelUnavailableError: no LiteRT runtime available…`).
- Grip value is captured server-side from the ESP32 push; the client's
  typed number is ignored when a real sensor reading exists, and the
  source (`sensor` / `manual`) is stored and displayed on the report.
- Vision repetitions are counted purely from body-movement detection;
  the +/− counter, keyboard shortcuts and the remote "rep" action were
  removed from the codebase.
- Tests without enough valid tracking are marked **incomplete** and are
  never scored.
- The combined report is blocked until all three assessments genuinely
  complete, and exactly **one** database record is written per screening
  even if the report page is refreshed.
- Balance sway is computed as RMS deviation of the body centre in cm,
  scaled through shoulder width, with thresholds calibrated to the pose
  sensor's noise floor so a steady healthy stance scores 4/4.

## Run it (for judges)

Requires **Python 3.10+** and **Windows/macOS/Linux**:

```bash
git clone https://github.com/Ishika508/MEDHA-Musculoskeletal-Screening.git
cd MEDHA-Musculoskeletal-Screening

python -m venv venv
venv\Scripts\activate              # Windows  (Linux/macOS: source venv/bin/activate)
pip install -r requirements.txt
pip install ai-edge-litert          # real on-device X-ray model runtime

# Windows one-click alternative: double-click run_medha.bat
venv\Scripts\python.exe app.py
```

Open <http://127.0.0.1:5000> — the home page shows a chip confirming
**`Classifier status: on-device model active`**.

### Guided flow

**Details → X-ray → Grip → Mobility tests → Result**

1. Enter a Patient ID and sex (height/weight optional → adds BMI context).
2. Upload a knee X-ray → analysed instantly by the real model.
3. Squeeze the grip handle at peak (or use manual entry, clearly labelled).
4. Run the three camera tests (allow camera access when prompted).
5. The combined report opens automatically and saves to `records.db`.

> **No ESP32?** Manual grip entry works and is labelled as such, or wire
> the ESP32 and run the USB bridge: `python serial_bridge.py` — no WiFi
> needed (see below).

## ESP32 + HX711 load-cell rig

Hardware: ESP32 (any dev board) + HX711 amplifier + 50 kg load cell.

Wiring — HX711 → ESP32:

```
VCC -> 3.3V     GND -> GND     DT -> GPIO 26     SCK -> GPIO 25
Load cell -> HX711:  Red E+ · Black E- · White A- · Green A+
```

1. Open `esp32/medha_esp32/medha_esp32.ino` in Arduino IDE
   (install the **HX711** library by Bogdan Necula).
2. Replace the placeholder network values at the top of the file:
   ```cpp
   const char* SSID      = "YOUR_WIFI_SSID";
   const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";
   const char* SERVER_HOST = "192.168.1.50"; // PC's current LAN IP (ipconfig)
   ```
   The PC and the ESP32 must be on the **same network**.
3. Upload. At boot the device tares itself, then streams kg over Serial
   every 100 ms and POSTs to `/api/grip` every 2 s.
4. In the dashboard grip step, watch the live reading while the patient
   squeezes; **Capture reading** locks the peak value in.

**WiFi unreliable for demos?** Plug the ESP32 into the PC by USB and run:

```bash
venv\Scripts\python.exe serial_bridge.py      # reads "12.4 kg" from Serial -> POSTs to /api/grip
```

This removes all network requirements (no firewall, no IP matching).

## API

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/`            | GET  | Step 1 · patient details |
| `/start`       | POST | Validate details, begin session |
| `/screen`      | GET  | Redirect to next incomplete step |
| `/screen/xray` | GET/POST | Step 2 · upload + real analysis |
| `/screen/grip` | GET  | Step 3 · live sensor / manual entry |
| `/capture_grip`| POST | Lock grip value into the session |
| `/screen/vision` | GET | Step 4 · MedhaVision in-flow |
| `/result`      | GET  | Guarded combined report |
| `/reset`       | POST | Clear the session |
| `/api/grip`            | POST | ESP32 push — `X-API-Key: MEDHA2026` |
| `/api/grip/latest`     | GET  | Latest sensor reading |
| `/api/vision/result`   | POST | Final vision summary from MedhaVision |
| `/api/vision/cmd`      | GET/POST | Operator remote (timing only) |
| `/vision`, `/vision/remote` | GET | Standalone vision page + scoreboard remote |

## Project layout

```
MEDHA-Musculoskeletal-Screening/
├── app.py                  Flask wizard + ESP32/vision APIs
├── inference.py            Real LiteRT X-ray classifier (no fake fallback)
├── fusion.py               X-ray + grip fusion (EWGSOP2 grip cutoffs)
├── database.py             SQLite storage (auto-migrated)
├── serial_bridge.py        USB fallback for the ESP32 (no WiFi needed)
├── run_medha.bat           One-click Windows launcher
├── medha_model.tflite      Bundled knee X-ray model
├── requirements.txt
├── esp32/medha_esp32/      Arduino sketch (HX711 -> Flask)
├── templates/              Jinja pages + shared progress rail
└── static/
    ├── css/                Healthcare design system
    ├── js/                 wizard, steps, MedhaVision engine (integrity-enforced)
    ├── vendor/             Vendored MediaPipe runtime
    └── models/             Vendored pose model
```

`records.db` is created on first run and git-ignored; uploads never
enter the repository.

## Tech stack

Flask · Jinja · SQLite · ai-edge-litert (TFLite) · MediaPipe Pose ·
ESP32 (Arduino) · HX711 · vanilla JS

## License

MIT — see [LICENSE](LICENSE).