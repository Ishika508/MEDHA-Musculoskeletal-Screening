"""MEDHA — Flask application (UI + guided screening wizard + ESP32 grip API).

Guided flow (session-tracked, one patient per browser session):
    GET  /                 -> patient details (ID, sex required; height/weight optional)
    POST /start            -> validates details, starts the screening session
    GET  /screen           -> redirects to the next incomplete step
    GET|POST /screen/xray  -> knee X-ray upload + REAL on-device model analysis
    GET  /screen/grip      -> live HX711 load-cell readings + capture
    POST /capture_grip     -> locks the grip value into the session (anti-tamper)
    GET  /screen/vision    -> MedhaVision functional-mobility tests
    GET  /result           -> combined report (requires all three steps)

Preserved API contracts
-----------------------
POST /api/grip          -> JSON {grip_kg, device_id} + X-API-Key: MEDHA2026
GET  /api/grip/latest   -> JSON {grip_kg, device_id, received_at}
POST /api/vision/result -> vision summary from the MedhaVision page
GET|POST /api/vision/cmd-> operator remote control

Integrity rules enforced here:
  * The X-ray classification ALWAYS comes from the real TFLite model
    (inference.ModelUnavailableError surfaces as an explicit error page).
  * Sensor-sourced grip values are captured SERVER-SIDE from the last
    ESP32 push — the browser cannot invent a number.
  * Every stored record keeps its grip source (sensor vs manual) and the
    vision SPPB summary so reviewers can audit how each result was made.
"""

import mimetypes
import os
import time
import uuid

from flask import Flask, jsonify, redirect, render_template, request, session, url_for
from werkzeug.utils import secure_filename

import database
import fusion
import inference

# Correct MIME types for locally-vendored MediaPipe Vision assets so the
# browser accepts the ES module / WASM files served by Flask.
mimetypes.add_type("text/javascript", ".mjs")
mimetypes.add_type("application/wasm", ".wasm")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
UPLOAD_DIR = os.path.join(BASE_DIR, "static", "uploads")

ALLOWED_EXTENSIONS = {"png", "jpg", "jpeg"}
API_KEY = "MEDHA2026"

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 16 * 1024 * 1024
# Local prototype — the secret key signs the session cookie only.
app.secret_key = os.environ.get("MEDHA_SECRET_KEY", "medha-local-dev-secret")

# In-memory store of the latest ESP32 grip reading (process lifetime).
LATEST_GRIP = {
    "grip_kg": None,
    "device_id": None,
    "received_at": None,
}
GRIP_FRESH_SECONDS = 15   # a reading must be newer than this to be captured


def allowed_file(filename):
    return "." in filename and filename.rsplit(".", 1)[1].lower() in ALLOWED_EXTENSIONS


def _blank_screening():
    return {
        "patient_id": "",
        "sex": "",
        "height_cm": None,
        "weight_kg": None,
        "xray": None,        # {"class","confidence","image"}
        "grip": None,        # {"kg","source"}
        "vision_done": False,
        "vision_band": None,
        "vision_sppb": None,
        "recorded": False,   # True once /result saved a DB row
    }


def _scr():
    return session.get("screening")


def _save_scr(scr):
    session["screening"] = scr
    session.modified = True


def _has_details(scr):
    return bool(scr and scr.get("patient_id") and scr.get("sex"))


def _next_step(scr):
    """Return the route name of the first incomplete step."""
    if not _has_details(scr):
        return "index"
    if not scr.get("xray"):
        return "screen_xray"
    if not scr.get("grip"):
        return "screen_grip"
    if not scr.get("vision_done"):
        return "screen_vision"
    return "result"


def _require_scr():
    scr = _scr()
    if not _has_details(scr):
        return None, redirect(url_for("index"))
    return scr, None


def _steps_state(active):
    """Completion map used by the progress rail on every step page."""
    scr = _scr() or {}
    done_xray = bool(scr.get("xray"))
    done_grip = bool(scr.get("grip"))
    done_vision = bool(scr.get("vision_done"))
    reached = {
        "details": True,
        "xray": done_xray,
        "grip": done_grip,
        "vision": done_vision,
        "result": _has_details(scr) and done_xray and done_grip and done_vision,
    }
    return {k: ("done" if reached[k] else "active" if k == active else "pending")
            for k in ("details", "xray", "grip", "vision", "result")}


# ------------------------------------------------------------------
# Step 1 — patient details
# ------------------------------------------------------------------

@app.route("/")
def index():
    scr = _scr()
    resume = None
    if scr and _has_details(scr) and not scr.get("recorded"):
        nxt = _next_step(scr)
        if nxt != "result":
            labels = {"screen_xray": "X-ray analysis",
                      "screen_grip": "Grip strength",
                      "screen_vision": "Mobility tests"}
            resume = {"label": labels[nxt], "url": url_for(nxt)}
    return render_template(
        "index.html",
        error=request.args.get("error"),
        resume=resume,
        model_ok=inference.model_available(),
        model_status=inference.model_status(),
        details=scr if scr else {},
    )


@app.route("/start", methods=["POST"])
def start_screening():
    patient_id = (request.form.get("patient_id") or "").strip()
    sex = (request.form.get("sex") or "").strip()

    def _opt_float(name, lo, hi):
        raw = (request.form.get(name) or "").strip()
        if not raw:
            return None
        try:
            v = float(raw)
        except ValueError:
            return None
        return v if lo <= v <= hi else None

    height = _opt_float("height_cm", 50, 272)
    weight = _opt_float("weight_kg", 2, 350)

    error = None
    if not patient_id:
        error = "Patient ID is required."
    elif len(patient_id) > 30:
        error = "Patient ID is too long (max 30 characters)."
    elif sex not in ("Female", "Male"):
        error = "Please select a valid sex."

    if error:
        return redirect(url_for("index", error=error))

    _save_scr(_blank_screening() | {
        "patient_id": patient_id,
        "sex": sex,
        "height_cm": height,
        "weight_kg": weight,
    })
    return redirect(url_for("screen_xray"))


@app.route("/reset", methods=["POST"])
def reset_screening():
    session.pop("screening", None)
    return redirect(url_for("index"))


@app.route("/screen")
def screen_resume():
    scr = _scr()
    if not _has_details(scr):
        return redirect(url_for("index"))
    return redirect(url_for(_next_step(scr)))


# ------------------------------------------------------------------
# Step 2 — knee X-ray analysis (REAL model only)
# ------------------------------------------------------------------

@app.route("/screen/xray", methods=["GET", "POST"])
def screen_xray():
    scr, bail = _require_scr()
    if bail:
        return bail

    error = None

    if request.method == "POST":
        file = request.files.get("xray")
        if not file or not file.filename:
            error = "Please attach a knee X-ray image."
        elif not allowed_file(file.filename):
            error = "X-ray must be a JPG, JPEG or PNG image."
        elif not inference.model_available():
            error = (
                "The X-ray classifier is unavailable on this machine "
                f"({inference.model_status()}). No result can be produced."
            )
        else:
            filename = secure_filename(file.filename)
            stored_name = f"{uuid.uuid4().hex}_{filename}"
            saved_path = os.path.join(UPLOAD_DIR, stored_name)
            file.save(saved_path)
            try:
                xray_class, confidence = inference.classify_xray(saved_path)
            except inference.ModelUnavailableError as exc:
                error = str(exc)
            else:
                scr["xray"] = {
                    "class": xray_class,
                    "confidence": confidence,
                    "image": stored_name,
                }
                _save_scr(scr)
                return redirect(url_for("screen_xray"))

    xray = scr.get("xray")
    return render_template(
        "xray_step.html",
        patient_id=scr["patient_id"],
        sex=scr["sex"],
        xray=xray,
        error=error or request.args.get("error"),
        steps=_steps_state("xray"),
    )


@app.route("/screen/xray/clear", methods=["POST"])
def screen_xray_clear():
    scr, bail = _require_scr()
    if bail:
        return bail
    scr["xray"] = None
    _save_scr(scr)
    return redirect(url_for("screen_xray"))


# ------------------------------------------------------------------
# Step 3 — grip strength (HX711 load cell via ESP32)
# ------------------------------------------------------------------

@app.route("/screen/grip")
def screen_grip():
    scr, bail = _require_scr()
    if bail:
        return bail
    if not scr.get("xray"):
        return redirect(url_for(_next_step(scr)))
    return render_template(
        "grip_step.html",
        patient_id=scr["patient_id"],
        grip=scr.get("grip"),
        error=request.args.get("error"),
        steps=_steps_state("grip"),
    )


@app.route("/capture_grip", methods=["POST"])
def capture_grip():
    """Lock the grip value into the session.

    source="sensor": the value is taken from THIS SERVER'S last ESP32
    reading (fresh within GRIP_FRESH_SECONDS) — the client cannot supply
    a number. source="manual": explicit operator entry, recorded as such.
    """
    scr, bail = _require_scr()
    if bail:
        return bail

    data = request.get_json(silent=True) or {}
    source = data.get("source")

    if source == "sensor":
        received_at = LATEST_GRIP["received_at"]
        age = (time.time() - received_at) if received_at else None
        if LATEST_GRIP["grip_kg"] is None or age is None or age > GRIP_FRESH_SECONDS:
            return jsonify({
                "success": False,
                "error": "No recent sensor reading. Check the ESP32 and try again.",
            }), 400
        kg = float(LATEST_GRIP["grip_kg"])
        if kg <= 0:
            return jsonify({
                "success": False,
                "error": "Sensor reports 0 kg — squeeze the handle, then capture.",
            }), 400

    elif source == "manual":
        try:
            kg = float(data.get("kg"))
        except (TypeError, ValueError):
            return jsonify({"success": False, "error": "Enter a numeric value."}), 400
        if not 0 <= kg <= 80:
            return jsonify({"success": False, "error": "Value must be between 0 and 80 kg."}), 400

    else:
        return jsonify({"success": False, "error": "Unknown capture source."}), 400

    scr["grip"] = {"kg": round(kg, 1), "source": source}
    _save_scr(scr)
    return jsonify({"success": True, "grip": scr["grip"]})


@app.route("/screen/grip/clear", methods=["POST"])
def screen_grip_clear():
    scr, bail = _require_scr()
    if bail:
        return bail
    scr["grip"] = None
    _save_scr(scr)
    return redirect(url_for("screen_grip"))


# ------------------------------------------------------------------
# Step 4 — MedhaVision functional mobility
# ------------------------------------------------------------------

@app.route("/screen/vision")
def screen_vision():
    scr, bail = _require_scr()
    if bail:
        return bail
    if not scr.get("xray") or not scr.get("grip"):
        return redirect(url_for("screen_resume"))
    return render_template(
        "vision.html",
        flow=True,
        steps=_steps_state("vision"),
        vision_done=scr.get("vision_done", False),
    )


# ------------------------------------------------------------------
# Combined result
# ------------------------------------------------------------------

def _severity(level_text):
    """Map a risk word to 0/1/2 for combining module results."""
    l = (level_text or "").lower()
    if "high" in l:
        return 2
    if "moderate" in l:
        return 1
    return 0


_SEVERITY_WORD = {0: "Within expected range", 1: "Moderate risk flag", 2: "High risk flag"}


@app.route("/result")
def result():
    scr, bail = _require_scr()
    if bail:
        return bail

    nxt = _next_step(scr)
    if nxt != "result":
        return redirect(url_for(nxt))

    xray = scr["xray"]
    grip = scr["grip"]
    grip_kg = grip["kg"]
    sex = scr["sex"]

    risk_level, explanation = fusion.fuse_risk(
        xray["class"], xray["confidence"], grip_kg, sex
    )

    # Optional BMI context (only when BOTH height and weight were provided).
    bmi = None
    if scr.get("height_cm") and scr.get("weight_kg"):
        h_m = scr["height_cm"] / 100.0
        bmi = round(scr["weight_kg"] / (h_m * h_m), 1)
        if bmi < 18.5:
            explanation.insert(-1, (
                f"BMI is {bmi} kg/m\u00b2 (underweight). Low body weight is an "
                "additional risk factor for reduced bone density and muscle loss."
            ))
        elif bmi >= 30:
            explanation.insert(-1, (
                f"BMI is {bmi} kg/m\u00b2 (obesity range). Excess weight adds joint "
                "load, which can aggravate musculoskeletal symptoms."
            ))

    grip_cutoff = 16 if sex == "Female" else 27
    grip_sev = 2 if grip_kg < grip_cutoff else 0

    modules = [
        {"name": "Knee X-ray AI classification",
         "sev": _severity(risk_level), "done": True},
        {"name": "Grip strength (load cell)",
         "sev": grip_sev, "done": True},
        {"name": "Functional mobility (MedhaVision)",
         "sev": _severity(scr.get("vision_band")), "done": True},
    ]
    top_sev = max(m["sev"] for m in modules)
    combined = {
        "level": {0: "Low", 1: "Moderate", 2: "High"}[top_sev],
        "modules": [
            {
                "name": m["name"],
                "status": _SEVERITY_WORD[m["sev"]] if m["done"]
                          else "Not performed this session",
            }
            for m in modules
        ],
    }

    if not scr.get("recorded"):
        database.insert_record(
            patient_id=scr["patient_id"],
            sex=sex,
            xray_class=xray["class"],
            confidence=xray["confidence"],
            grip_kg=grip_kg,
            risk_level=risk_level,
            explanation="\n\n".join(explanation),
            xray_image=xray["image"],
            height_cm=scr.get("height_cm"),
            weight_kg=scr.get("weight_kg"),
            bmi=bmi,
            grip_source=grip["source"],
            vision_band=scr.get("vision_band"),
            vision_sppb=scr.get("vision_sppb"),
        )
        scr["recorded"] = True
        _save_scr(scr)

    return render_template(
        "result.html",
        patient_id=scr["patient_id"],
        sex=sex,
        height_cm=scr.get("height_cm"),
        weight_kg=scr.get("weight_kg"),
        bmi=bmi,
        xray_class=xray["class"],
        confidence=xray["confidence"],
        grip_kg=grip_kg,
        grip_source=grip["source"],
        risk_level=risk_level,
        explanation=explanation,
        xray_image="uploads/" + xray["image"],
        vision_sppb=scr.get("vision_sppb"),
        vision_band=scr.get("vision_band"),
        combined=combined,
    )


# ------------------------------------------------------------------
# ESP32 grip API (unchanged contract)
# ------------------------------------------------------------------

@app.route("/api/grip", methods=["POST"])
def api_grip():
    key = request.headers.get("X-API-Key")
    if key != API_KEY:
        return jsonify({"success": False, "error": "Invalid API key"}), 401

    data = request.get_json(silent=True) or {}
    grip_kg = data.get("grip_kg")
    if grip_kg is None:
        return jsonify({"success": False, "error": "grip_kg is required"}), 400

    try:
        grip_kg = float(grip_kg)
    except (TypeError, ValueError):
        return jsonify({"success": False, "error": "grip_kg must be numeric"}), 400

    LATEST_GRIP.update(
        grip_kg=grip_kg,
        device_id=data.get("device_id", "ESP32"),
        received_at=time.time(),
    )

    return jsonify({"success": True, "grip_kg": grip_kg})


@app.route("/api/grip/latest", methods=["GET"])
def api_grip_latest():
    return jsonify({
        "grip_kg": LATEST_GRIP["grip_kg"],
        "device_id": LATEST_GRIP["device_id"],
        "received_at": LATEST_GRIP["received_at"],
    })


# ------------------------------------------------------------------
# MedhaVision APIs
# ------------------------------------------------------------------

@app.route("/vision")
def vision():
    """Standalone MedhaVision page (also reachable outside the wizard)."""
    return render_template("vision.html", flow=False, vision_done=False)


@app.route("/vision/remote")
def vision_remote():
    return render_template("vision_remote.html")


VISION_CMD = {"action": None}


@app.route("/api/vision/cmd", methods=["GET", "POST"])
def vision_cmd():
    if request.method == "POST":
        data = request.get_json(silent=True) or {}
        action = data.get("action")
        if action in ("start", "done", "stop"):
            VISION_CMD["action"] = action
            return jsonify({"success": True, "action": action})
        return jsonify({"success": False, "error": "unknown action"}), 400
    action = VISION_CMD["action"]
    VISION_CMD["action"] = None  # read-once semantics
    return jsonify({"action": action})


@app.route("/api/vision/result", methods=["POST"])
def api_vision_result():
    """Receive the completed MedhaVision summary (SPPB + composite risk)."""
    data = request.get_json(silent=True) or {}

    def _int(key):
        v = data.get(key)
        try:
            return max(0, min(12, int(v)))
        except (TypeError, ValueError):
            return None

    sppb_total = _int("sppb_total")
    band = data.get("band")
    if band not in ("low", "moderate", "high", "incomplete"):
        return jsonify({"success": False, "error": "valid band is required"}), 400
    if band != "incomplete" and sppb_total is None:
        return jsonify({"success": False, "error": "sppb_total is required"}), 400

    risk_100 = data.get("risk_100")
    try:
        risk_100 = None if risk_100 is None else max(0, min(100, int(risk_100)))
    except (TypeError, ValueError):
        risk_100 = None

    database.save_vision_summary(
        sppb_total=sppb_total,
        sppb_chair=_int("sppb_chair"),
        sppb_gait=_int("sppb_gait"),
        sppb_balance=_int("sppb_balance"),
        risk_100=risk_100,
        band=band,
        incomplete=(data.get("incomplete") or None),
        detail=data.get("detail") or None,
    )

    # Track completion inside the active screening session.
    scr = _scr()
    if scr:
        if band == "incomplete":
            scr["vision_done"] = False
        else:
            scr["vision_done"] = True
            scr["vision_band"] = band
            scr["vision_sppb"] = data.get("sppb_display") or (
                f"{sppb_total} / 12" if sppb_total is not None else None
            )
        _save_scr(scr)

    return jsonify({"success": True})


def create_app():
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    database.init_db()
    return app


if __name__ == "__main__":
    create_app()
    print(f"MEDHA running on http://127.0.0.1:5000")
    print(f"Classifier status: {inference.model_status()}")
    app.run(host="0.0.0.0", port=5000, debug=False)
