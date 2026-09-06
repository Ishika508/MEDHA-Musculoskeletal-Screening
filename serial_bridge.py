"""
MEDHA USB serial bridge — WiFi-free grip readings.

If the ESP32 cannot reach the PC over WiFi (hotspot isolation, rotating
IPs, firewall...), this bridge reads the same "12.4 kg" lines the
sketch prints over the USB cable and pushes them to the local Flask API.
No network required: one USB cable does everything, including power.

Usage (from the medha folder):
    venv\\Scripts\\python.exe serial_bridge.py            # auto-detect port
    venv\\Scripts\\python.exe serial_bridge.py COM5       # explicit port

Keep the dashboard grip page open; press "Capture reading" at peak.
"""

import re
import sys
import time

import requests
import serial
import serial.tools.list_ports

API_URL = "http://127.0.0.1:5000/api/grip"
API_KEY = "MEDHA2026"
BAUD = 115200

LINE_RE = re.compile(r"([0-9]+(?:\.[0-9]+)?)\s*kg", re.IGNORECASE)


def find_port():
    ports = list(serial.tools.list_ports.comports())
    for p in ports:
        desc = (p.description or "").lower()
        if "cp210" in desc or "ch340" in desc or "silicon labs" in desc \
                or "usb-serial" in desc or "esp32" in desc:
            return p.device
    return ports[0].device if ports else None


def push(kg):
    try:
        r = requests.post(
            API_URL,
            json={"grip_kg": kg, "device_id": "ESP32-HX711"},
            headers={"X-API-Key": API_KEY},
            timeout=3,
        )
        status = "ok" if r.ok else f"HTTP {r.status_code}"
    except Exception as exc:
        status = f"failed ({exc})"
    print(f"[bridge] {kg:.1f} kg -> server {status}")


def main():
    port = sys.argv[1] if len(sys.argv) > 1 else find_port()
    if not port:
        print("No serial port found. Plug in the ESP32 and retry.")
        sys.exit(1)

    print(f"[bridge] Opening {port} @ {BAUD} ...")
    ser = serial.Serial(port, BAUD, timeout=2)
    print(f"[bridge] Forwarding kg readings to {API_URL}")
    print("[bridge] Ctrl+C to stop.\n")

    last_sent = 0.0
    last_t = 0.0

    while True:
        line = ser.readline().decode("ascii", errors="ignore")
        m = LINE_RE.search(line)
        if not m:
            continue
        kg = float(m.group(1))
        now = time.time()
        if kg != last_sent or now - last_t >= 1.0:
            push(kg)
            last_sent = kg
            last_t = now


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n[bridge] Stopped.")
