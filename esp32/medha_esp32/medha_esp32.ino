/*
 * MEDHA — ESP32 + HX711 Load Cell Grip-Strength Bridge
 * ----------------------------------------------------
 * Sensor code = the proven standalone sketch (identical pins,
 * calibration 5800, asymmetric filter, 0.1 kg quantisation).
 * Only addition: WiFi + POST to the MEDHA Flask API every 2 s.
 *
 * HTTP -1 means "could not connect". Usual causes, in order:
 *   1) SERVER_HOST below is not the PC's CURRENT LAN IP (ipconfig)
 *   2) PC and ESP32 are not on the same WiFi network
 *   3) Windows Firewall blocks inbound TCP 5000 (allow Python,
 *      or run as admin:
 *      netsh advfirewall firewall add rule name="MEDHA 5000" dir=in action=allow protocol=TCP localport=5000 )
 *
 * API:
 *   POST /api/grip        JSON {grip_kg, device_id} + X-API-Key: MEDHA2026
 *
 * Wiring (HX711 -> ESP32):
 *   VCC -> 3.3V   GND -> GND   DT -> GPIO 26   SCK -> GPIO 25
 * Load cell -> HX711: Red E+ · Black E- · White A- · Green A+
 */

#include "HX711.h"
#include <WiFi.h>
#include <HTTPClient.h>

// ===================== WIFI CONFIGURATION =====================
// The WiFi the ESP32 joins. It MUST be the same network the PC is on.
// Set yours here (never share these with anyone).

const char* SSID     = "YOUR_WIFI_SSID";
const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";

// ===================== SERVER CONFIGURATION ===================

const char* SERVER_HOST = "192.168.1.50";  // <- PC's CURRENT LAN IP: run `ipconfig`, pick the Wi-Fi adapter's IPv4. Hotspot IPs change on reconnect!
const int   SERVER_PORT = 5000;

String SERVER_URL = "http://" + String(SERVER_HOST) + ":" + String(SERVER_PORT) + "/api/grip";

const char* API_KEY = "MEDHA2026";

// =====================================
// HX711 PIN CONFIGURATION
// =====================================

#define DT_PIN 26
#define SCK_PIN 25

HX711 scale;

// =====================================
// CALIBRATION
// =====================================

float calibration_factor = 5800.0;

long zero_offset = 0;

// =====================================
// FILTER SETTINGS
// =====================================

// Smooth response when load is increasing
const float ALPHA_UP = 0.10;

// Fast response when load is decreasing
const float ALPHA_DOWN = 0.90;

// Anything below this is considered zero
const float ZERO_THRESHOLD = 0.05;

// =====================================
// WEIGHT VARIABLE
// =====================================

float filtered_weight = 0.0;

// Latest quantised kg value (sent over HTTP)
float display_weight = 0.0;

// =====================================
// TIMING
// =====================================

// Send data every 2 seconds
const unsigned long SEND_INTERVAL_MS = 2000;

unsigned long lastSend = 0;


// ==========================================================
// SETUP
// ==========================================================

void setup() {

  Serial.begin(115200);

  delay(1000);

  Serial.println();
  Serial.println("=================================");
  Serial.println("MEDHA ESP32 HX711 GRIP BRIDGE");
  Serial.println("=================================");

  // Initialize HX711
  scale.begin(DT_PIN, SCK_PIN);

  delay(1000);

  // ===================================
  // ZERO / TARE CALIBRATION
  // ===================================

  // Make sure there is no load or tension
  Serial.println("Taring... keep the handle unloaded.");
  delay(2000);

  // Take 100 readings for a stable zero
  zero_offset = scale.read_average(100);

  filtered_weight = 0.0;
  display_weight = 0.0;

  Serial.print("Zero offset: ");
  Serial.println(zero_offset);

  // ===================================
  // WIFI
  // ===================================

  WiFi.mode(WIFI_STA);

  Serial.print("Connecting to WiFi: ");
  Serial.println(SSID);

  WiFi.begin(SSID, WIFI_PASS);

  unsigned long start = millis();

  while (WiFi.status() != WL_CONNECTED) {

    if (millis() - start > 20000) {

      Serial.println();
      Serial.println("WiFi connection failed.");
      Serial.println("Check SSID/password. Restarting in 5 s...");
      delay(5000);
      ESP.restart();
    }

    delay(400);
    Serial.print(".");
  }

  Serial.println();
  Serial.println("WiFi connected.");

  Serial.print("ESP32 IP       : ");
  Serial.println(WiFi.localIP());

  Serial.print("Gateway        : ");
  Serial.println(WiFi.gatewayIP());

  Serial.print("Target server  : ");
  Serial.println(SERVER_URL);

  Serial.println("Sensor ready - readings in kg.");
  Serial.println();

  // Quick reachability test so problems show up immediately
  sendReading(0.0);
}


// ==========================================================
// SEND DATA TO FLASK SERVER
// ==========================================================

void sendReading(float kg) {

  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[NET] WiFi disconnected - data not sent.");
    return;
  }

  HTTPClient http;

  http.setConnectTimeout(4000);
  http.setTimeout(4000);

  if (!http.begin(SERVER_URL)) {
    Serial.println("[NET] http.begin() failed - bad URL.");
    return;
  }

  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-Key", String(API_KEY));

  // ==========================
  // CREATE JSON PAYLOAD
  // ==========================

  String payload = "{";
  payload += "\"grip_kg\":";
  payload += String(kg, 1);
  payload += ",\"device_id\":\"ESP32-HX711\"";
  payload += "}";

  // ==========================
  // SEND POST REQUEST
  // ==========================

  int httpCode = http.POST(payload);

  Serial.print("[NET] POST -> HTTP ");
  Serial.println(httpCode);

  if (httpCode == 200) {
    Serial.print("[NET] Server: ");
    Serial.println(http.getString());
  }
  else if (httpCode > 0) {
    Serial.print("[NET] Unexpected server reply: ");
    Serial.println(http.getString());
  }
  else if (httpCode == -1) {
    // CONNECTION FAILED - almost always wrong IP / different network / firewall
    Serial.println("[NET] CONNECTION FAILED (-1). Checklist:");
    Serial.println("      1. Is SERVER_HOST still this PC's current IP? Run 'ipconfig'.");
    Serial.println("      2. Is the PC on the SAME WiFi as this ESP32?");
    Serial.print(  "      3. Open http://");
    Serial.print(SERVER_HOST);
    Serial.println(":5000/ in the phone browser on that WiFi - if it fails, it's firewall/network, not this sketch.");
  }
  else {
    Serial.print("[NET] HTTP error: ");
    Serial.println(http.errorToString(httpCode));
  }

  http.end();
}


// ==========================================================
// MAIN LOOP  (measurement logic unchanged from your sketch)
// ==========================================================

void loop() {

  // ===================================
  // READ HX711
  // ===================================

  long raw = scale.read_average(20);


  // ===================================
  // CONVERT TO KG
  // ===================================

  float weight =
      ((float)raw - (float)zero_offset)
      / calibration_factor;


  // ===================================
  // REMOVE NEGATIVE VALUES
  // ===================================

  if (weight < 0.0) {
    weight = 0.0;
  }


  // ===================================
  // FAST ZERO DETECTION
  // ===================================

  if (weight <= ZERO_THRESHOLD) {

    filtered_weight = 0.0;

  }

  else {

    // =================================
    // LOAD INCREASING
    // =================================

    if (weight > filtered_weight) {

      filtered_weight =
          filtered_weight +
          ALPHA_UP * (weight - filtered_weight);

    }

    // =================================
    // LOAD DECREASING / RELEASE
    // =================================

    else {

      filtered_weight =
          filtered_weight +
          ALPHA_DOWN * (weight - filtered_weight);
    }
  }


  // ===================================
  // PREVENT NEGATIVE OUTPUT
  // ===================================

  if (filtered_weight < 0.0) {
    filtered_weight = 0.0;
  }


  // ===================================
  // QUANTIZE TO 0.1 KG
  // ===================================

  display_weight =
      round(filtered_weight * 10.0) / 10.0;


  // ===================================
  // ZERO LOCK AFTER QUANTIZATION
  // ===================================

  if (display_weight < 0.1) {
    display_weight = 0.0;
  }


  // ===================================
  // OUTPUT ONLY WEIGHT
  // ===================================

  Serial.print(display_weight, 1);
  Serial.println(" kg");


  // ===================================
  // SEND TO SERVER EVERY 2 SEC
  // ===================================

  unsigned long now = millis();

  if (
    WiFi.status() == WL_CONNECTED &&
    now - lastSend >= SEND_INTERVAL_MS
  ) {

    sendReading(display_weight);

    lastSend = now;
  }


  // Update every 100 ms
  delay(100);
}
