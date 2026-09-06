/* MEDHA — grip step: live HX711 polling, trace, peak-hold, capture.
   The captured VALUE is decided by the server from its own last ESP32
   reading, so the browser cannot submit a made-up number. */
(function () {
  'use strict';

  var captureBtn = document.getElementById('capture-btn');
  if (!captureBtn) return;

  var POLL_INTERVAL = 1000;
  var FRESH_MS = 12000;      // reading considered fresh for this long
  var TRACE_POINTS = 44;
  var TRACE_SCALE_KG = 60;   // trace full-scale

  var sensorDot = document.getElementById('sensor-dot');
  var sensorLabel = document.getElementById('sensor-label');
  var sensorSub = document.getElementById('sensor-sub');
  var sensorValue = document.getElementById('sensor-value');
  var sensorUpdated = document.getElementById('sensor-updated');
  var refreshBtn = document.getElementById('sensor-refresh');
  var traceLine = document.getElementById('signal-trace-line');
  var peakValueEl = document.getElementById('peak-value');

  var traceValues = [];
  var hasSeenReading = false;
  var peakKg = 0;
  var capturing = false;

  function setStatus(kind, label, sub) {
    sensorDot.className = 'status-dot is-' + kind;
    sensorLabel.textContent = label;
    sensorSub.textContent = sub;
  }

  function drawTrace() {
    var pts = [];
    for (var i = 0; i < TRACE_POINTS; i++) {
      var value = i < traceValues.length ? traceValues[traceValues.length - 1 - i] : 0;
      var x = 300 - ((i / (TRACE_POINTS - 1)) * 300);
      var y = 23 - (value / 100) * 20;
      pts.push(x.toFixed(1) + ',' + y.toFixed(1));
    }
    traceLine.setAttribute('points', pts.join(' '));
  }

  function pushTrace(kg) {
    traceValues.push(Math.max(0, Math.min(100, (kg / TRACE_SCALE_KG) * 100)));
    if (traceValues.length > TRACE_POINTS) traceValues.shift();
    drawTrace();
  }

  function timestampLabel(sec) {
    var d = new Date(sec * 1000);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function handleLatest(data) {
    var now = Date.now() / 1000;
    var receivedAt = data && data.received_at ? Number(data.received_at) : null;
    var kg = data && data.grip_kg !== null && data.grip_kg !== undefined ? Number(data.grip_kg) : null;
    var fresh = receivedAt && (now - receivedAt) * 1000 < FRESH_MS;

    if (kg !== null) {
      hasSeenReading = true;
      if (fresh) {
        setStatus('connected', 'ESP32 connected', 'Live load-cell reading');
        sensorUpdated.textContent = 'Updated ' + timestampLabel(receivedAt);
        captureBtn.disabled = capturing || kg <= 0;
        if (kg > peakKg) {
          peakKg = kg;
          peakValueEl.textContent = kg.toFixed(1);
        }
      } else {
        setStatus('waiting', 'ESP32 idle', 'Last reading ' + timestampLabel(receivedAt));
        sensorUpdated.textContent = '';
        captureBtn.disabled = true;
      }
      sensorValue.textContent = kg.toFixed(1);
      pushTrace(kg);
    } else {
      if (hasSeenReading) {
        setStatus('error', 'Sensor connection unavailable', 'Manual entry is available below');
      } else {
        setStatus('waiting', 'Waiting for ESP32', 'No load-cell reading received yet');
      }
      sensorValue.textContent = '\u2014';
      sensorUpdated.textContent = '';
      traceValues.push(0);
      if (traceValues.length > TRACE_POINTS) traceValues.shift();
      drawTrace();
      captureBtn.disabled = true;
    }
  }

  function pollSensor() {
    fetch('/api/grip/latest')
      .then(function (res) { return res.json(); })
      .then(handleLatest)
      .catch(function () {
        setStatus('error', 'Sensor connection unavailable', 'Manual entry is available below');
        captureBtn.disabled = true;
      });
  }

  refreshBtn.addEventListener('click', pollSensor);
  setInterval(pollSensor, POLL_INTERVAL);
  pollSensor();

  /* ---------- Capture (server decides the value) ---------- */
  captureBtn.addEventListener('click', function () {
    if (capturing) return;
    capturing = true;
    captureBtn.disabled = true;
    document.getElementById('error-grip-capture').textContent = '';

    fetch('/capture_grip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'sensor' })
    })
      .then(function (res) { return res.json().then(function (j) { return { ok: res.ok, j: j }; }); })
      .then(function (r) {
        if (r.ok && r.j.success) {
          window.location.reload();
        } else {
          capturing = false;
          captureBtn.disabled = false;
          document.getElementById('error-grip-capture').textContent =
            (r.j && r.j.error) || 'Capture failed. Try again.';
        }
      })
      .catch(function () {
        capturing = false;
        captureBtn.disabled = false;
        document.getElementById('error-grip-capture').textContent = 'Network error — try again.';
      });
  });

  /* ---------- Manual fallback ---------- */
  var manualBtn = document.getElementById('capture-manual-btn');
  manualBtn.addEventListener('click', function () {
    var input = document.getElementById('grip_kg_manual');
    var err = document.getElementById('error-grip-manual');
    err.textContent = '';
    var raw = input.value.trim();
    if (!raw || isNaN(Number(raw)) || Number(raw) < 0 || Number(raw) > 80) {
      err.textContent = 'Enter a grip strength between 0 and 80 kg.';
      return;
    }
    fetch('/capture_grip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'manual', kg: Number(raw) })
    })
      .then(function (res) { return res.json().then(function (j) { return { ok: res.ok, j: j }; }); })
      .then(function (r) {
        if (r.ok && r.j.success) {
          window.location.reload();
        } else {
          err.textContent = (r.j && r.j.error) || 'Could not save the value.';
        }
      })
      .catch(function () { err.textContent = 'Network error \u2014 try again.'; });
  });

  drawTrace();
})();
