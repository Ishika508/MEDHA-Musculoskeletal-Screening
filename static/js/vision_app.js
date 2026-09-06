/* ============================================================
   MEDHA Vision — application layer (plain script, no modules)

   This file intentionally avoids ES modules so the UI can NEVER
   go dead: card selection, keyboard shortcuts, phone remote,
   scoring and results all work even if camera / pose tracking
   fails completely. Pose tracking (vision.js module) is optional
   and plugs in through window.visionOnLandmarks.
   ============================================================ */
'use strict';

(function () {
  /* ---------- DOM ---------- */
  const $ = (id) => document.getElementById(id);
  const video = $('cam');
  const canvas = $('overlay');
  const ctx = canvas.getContext('2d');
  const hudTrackingText = $('hud-tracking-text');
  const hudTracking = $('hud-tracking');
  const hudTimer = $('hud-timer');
  const stageEl = $('vision-stage');
  const setupEl = $('vision-setup');
  const resultsEl = $('vision-results');
  const metricValue = $('metric-value');
  const metricUnit = $('metric-unit');
  const metricLabel = $('metric-label');
  const stageState = $('stage-state');
  const progressFill = $('stage-progress-fill');
  const btnStart = $('btn-start');
  const btnAbort = $('btn-abort');

  /* ---------- state ---------- */
  const TESTS = ['chair', 'gait', 'balance'];
  const results = {};
  let currentTest = null;
  let phase = 'idle';          // idle | ready | running | done
  let frameCount = 0;

  /* ---------- helpers ---------- */
  function movingAvg(arr, win) {
    const out = [];
    for (let i = 0; i < arr.length; i++) {
      let s = 0, n = 0;
      for (let j = Math.max(0, i - win + 1); j <= i; j++) { s += arr[j]; n++; }
      out.push(s / n);
    }
    return out;
  }
  function angle3pt(a, b, c) {
    const ang = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(a[1] - b[1], a[0] - b[0]);
    let deg = Math.abs(ang * 180 / Math.PI);
    if (deg > 180) deg = 360 - deg;
    return deg;
  }
  function barColor(score) {
    return score >= 80 ? 'var(--c-green)' : score >= 60 ? 'var(--c-amber)' : 'var(--c-red)';
  }

  /* ---------- error reporting (silent — UI stays clean) ---------- */
  function showError() { /* no-op */ }
  function clearError() { /* no-op */ }

  /* ============================================================
     Chair stand test
     ============================================================ */
  const chair = {
    series: [], smoothed: [], state: 'SEATED',
    seatedRefY: null, riseStartY: 0,
    repCount: 0, targetReps: 5,
    lastRepFrame: -20, minRepFrames: 20, minAmplitude: 0.08,
    tFirstRise: null, tLastSit: null, tStartedAt: null, kneeAngles: [],
  };
  function resetChair() {
    Object.assign(chair, {
      series: [], smoothed: [], state: 'SEATED',
      seatedRefY: null, riseStartY: 0,
      repCount: 0, lastRepFrame: -20,
      tFirstRise: null, tLastSit: null, tStartedAt: null, kneeAngles: [],
    });
  }

  function chairFrame(now, lm) {
    if (lm) {
      const HIP = { l: 23, r: 24, lk: 25, rk: 26, la: 27, ra: 28 };
      const hipY = (lm[HIP.l].y + lm[HIP.r].y) / 2;
      chair.series.push(hipY);
      if (chair.series.length > 90) chair.series.shift();
      chair.smoothed = movingAvg(chair.series, 13);
      const cur = chair.smoothed[chair.smoothed.length - 1];

      if (chair.seatedRefY === null && chair.series.length >= 30) {
        chair.seatedRefY = chair.series.slice(0, 30).reduce((a, b) => a + b, 0) / 30;
      }
      const lk = angle3pt([lm[HIP.l].x, lm[HIP.l].y], [lm[HIP.lk].x, lm[HIP.lk].y], [lm[HIP.la].x, lm[HIP.la].y]);
      const rk = angle3pt([lm[HIP.r].x, lm[HIP.r].y], [lm[HIP.rk].x, lm[HIP.rk].y], [lm[HIP.ra].x, lm[HIP.ra].y]);

      if (chair.smoothed.length >= 5) {
        const prevTrend = cur - chair.smoothed[chair.smoothed.length - 4];
        const framesSinceRep = frameCount - chair.lastRepFrame;
        const rangeOk = chair.seatedRefY === null || cur > chair.seatedRefY - chair.minAmplitude;
        switch (chair.state) {
          case 'SEATED':
            if (prevTrend < -0.008 && rangeOk) {
              chair.state = 'RISING';
              chair.riseStartY = cur;
              if (chair.tFirstRise === null) chair.tFirstRise = now;
            }
            break;
          case 'RISING':
            if (prevTrend >= -0.003) {
              if (Math.abs(chair.riseStartY - cur) >= chair.minAmplitude) {
                chair.state = 'STANDING';
                chair.kneeAngles.push([lk, rk]);
              } else chair.state = 'SEATED';
            }
            break;
          case 'STANDING':
            if (prevTrend > 0.008) chair.state = 'SITTING';
            break;
          case 'SITTING':
            if (prevTrend <= 0.003) {
              if (framesSinceRep >= chair.minRepFrames && chair.repCount < chair.targetReps) {
                chair.repCount += 1;
                chair.lastRepFrame = frameCount;
                chair.tLastSit = now;
                syncChairUi();
                if (chair.repCount >= chair.targetReps) finishChair();
              }
              chair.state = 'SEATED';
            }
            break;
        }
      }
      stageState.textContent = 'State: ' + chair.state.toLowerCase() + ' · stand up and sit down fully';
    } else {
      stageState.textContent = 'Waiting for camera tracking — repetitions can only be counted from real movement.';
    }
  }

  function syncChairUi() {
    metricValue.textContent = chair.repCount;
    progressFill.style.width = Math.min(100, (chair.repCount / chair.targetReps) * 100) + '%';
  }

  function finishChair() {
    if (phase === 'done') return;
    phase = 'done';
    const total = (chair.tFirstRise && chair.tLastSit)
      ? (chair.tLastSit - chair.tFirstRise) / 1000
      : chair.tStartedAt ? (performance.now() - chair.tStartedAt) / 1000 : 0;
    const reps = chair.repCount;
    const avg = total / Math.max(reps, 1);
    const asym = chair.kneeAngles.length
      ? chair.kneeAngles.reduce((s, p) => s + Math.abs(p[0] - p[1]) / ((p[0] + p[1]) / 2) * 100, 0) / chair.kneeAngles.length
      : 0;

    // Integrity: only repetitions detected from real body movement count.
    // There is no manual counter — a missed rep means the test must be re-run.
    const isInvalid = reps < 5 || total > 60 || total <= 0;

    // Live score mirrors the final SPPB sub-score so the card and the
    // combined report can never disagree.
    const pts = !isInvalid
      ? (total >= 19.2 ? 1 : total >= 16.2 ? 2 : total >= 13.7 ? 3 : 4)
      : null;
    const PTS_SCORE = { 4: 95, 3: 82, 2: 68, 1: 55 };
    const score = pts !== null ? PTS_SCORE[pts] : 60;

    results.chair = {
      name: 'Chair stand (5× sit-to-stand)',
      status: isInvalid ? (reps === 0 ? 'no_reps_detected' : 'incomplete') : 'complete',
      total_time_seconds: isInvalid ? null : total,
      repetitions: reps,
      score: score,
      flag: pts !== null && pts >= 3 ? 'normal_range' : 'review',
      metrics: [
        ['Repetitions completed', reps + ' / 5', 'repetition_count'],
        ['Total completion time', !isInvalid && total > 0 ? total.toFixed(1) + ' s' : '—', 'duration_seconds'],
        ['Average per repetition', !isInvalid && avg > 0 ? avg.toFixed(1) + ' s' : '—', 'rise_time_mean'],
        ['Mean knee asymmetry', asym.toFixed(1) + ' %', 'knee_angle_range'],
      ],
      summary: reps >= 5
        ? 'Completed ' + reps + ' sit-to-stand repetitions in ' + total.toFixed(1) + ' seconds.'
        : 'Only ' + reps + ' of 5 repetitions were detected from body movement — re-run the test.',
    };
    markTestDone('chair');
  }

  /* ============================================================
     Gait speed test
     ============================================================ */
  const gait = {
    distance: 4.0, tStart: null, stepTimes: [],
    diffSeries: [], footState: 0, lastHipY: null, hipDir: 0,
  };
  function resetGait() {
    gait.tStart = null; gait.stepTimes = [];
    gait.diffSeries = []; gait.footState = 0;
    gait.lastHipY = null; gait.hipDir = 0;
  }

  function gaitFrame(now, lm) {
    if (gait.tStart === null) return;
    const el = (now - gait.tStart) / 1000;
    hudTimer.textContent = el.toFixed(1) + ' s';
    metricLabel.textContent = 'Steps detected';
    metricValue.textContent = String(gait.stepTimes.length);
    metricUnit.textContent = 'steps';
    stageState.textContent = 'Walking… click “Stop & record” the moment any body part crosses the 4 m line.';
    if (!lm) return;

    const sw = Math.abs(lm[11].x - lm[12].x);

    const lA = lm[27], rA = lm[28];
    if (sw > 0.02 && lA && rA && lA.visibility > 0.45 && rA.visibility > 0.45) {
      const diff = (rA.y - lA.y) / sw;
      gait.diffSeries.push(diff);
      if (gait.diffSeries.length > 7) gait.diffSeries.shift();
      const s = gait.diffSeries.reduce((a, b) => a + b, 0) / gait.diffSeries.length;
      const TH = 0.22;
      if (gait.footState >= 0 && s < -TH) { gait.footState = -1; gait.stepTimes.push(now); }
      else if (gait.footState <= 0 && s > TH) { gait.footState = 1; gait.stepTimes.push(now); }
      return;
    }

    const hipY = (lm[23].y + lm[24].y) / 2;
    const scale = sw > 0.02 ? sw : 0.15;
    if (gait.lastHipY !== null) {
      const d = (hipY - gait.lastHipY) / scale;
      if (gait.hipDir <= 0 && d > 0.06) { gait.hipDir = 1; gait.stepTimes.push(now); }
      else if (gait.hipDir >= 0 && d < -0.06) { gait.hipDir = -1; gait.stepTimes.push(now); }
    }
    gait.lastHipY = hipY;
  }

  function stopGait(now) {
    if (phase === 'done') return;
    phase = 'done';
    const buttonElapsed = (now - gait.tStart) / 1000;

    // Preferred timing: first detected step -> last detected step.
    // Button clicks carry human reaction delay on both ends (easily
    // +1-2 s), which would unfairly deflate the score. Fall back to the
    // button window only when fewer than 4 steps were detected.
    let elapsed = buttonElapsed;
    let timingBasis = 'button-to-button';
    if (gait.stepTimes.length >= 4) {
      elapsed = (gait.stepTimes[gait.stepTimes.length - 1] - gait.stepTimes[0]) / 1000;
      timingBasis = 'first step → last step';
    }

    const speed = elapsed > 0 ? gait.distance / elapsed : 0;
    const steps = gait.stepTimes.length;
    const isInvalid = elapsed <= 0 || speed <= 0;

    // Live score mirrors the final SPPB sub-score so the card and the
    // combined report can never disagree.
    const pts = !isInvalid
      ? (elapsed > 8.70 ? 1 : elapsed >= 6.21 ? 2 : elapsed >= 4.83 ? 3 : 4)
      : null;
    const PTS_SCORE = { 4: 95, 3: 82, 2: 68, 1: 55 };
    const score = pts !== null ? PTS_SCORE[pts] : 55;

    results.gait = {
      name: 'Gait speed (4 m walk)',
      status: isInvalid ? 'walk_not_detected' : 'complete',
      time_seconds: elapsed,
      gait_speed_mps: speed,
      score: score,
      flag: pts !== null && pts >= 3 ? 'normal_range' : 'review',
      metrics: [
        ['Gait speed', speed > 0 ? speed.toFixed(2) + ' m/s' : '—', 'gait_speed_mps'],
        ['Distance', gait.distance.toFixed(1) + ' m', 'distance'],
        ['Time', elapsed > 0 ? elapsed.toFixed(1) + ' s' : '—', 'gait_duration'],
        ['Timing basis', timingBasis, 'timing_method'],
        ['Steps detected', String(steps), 'step_count'],
      ],
      summary: 'Covered 4 m at ' + speed.toFixed(2) + ' m/s over ' + elapsed.toFixed(1) +
               ' seconds (' + timingBasis + ').',
    };
    markTestDone('gait');
  }

  /* ============================================================
     Balance sway test
     ============================================================ */
  const balance = { duration: 10, pts: [], shoulderW: [], tDetected: null, tStart: null };
  function resetBalance() {
    balance.pts = []; balance.shoulderW = []; balance.tDetected = null; balance.tStart = null;
  }

  function balanceFrame(now, lm) {
    if (balance.tStart === null) {
      if (lm) {
        if (balance.tDetected === null) balance.tDetected = now;
        setTracking(true, 'Subject detected · starting…');
        stageState.textContent = 'Hold still — recording starts shortly…';
        if (now - balance.tDetected >= 1200) balance.tStart = now;
      } else {
        balance.tDetected = balance.tDetected || now;
        if (now - balance.tDetected >= 1200) balance.tStart = now;
        stageState.textContent = 'Recording (manual mode) — hold still…';
      }
      return;
    }

    const el = (now - balance.tStart) / 1000;
    if (el <= balance.duration) {
      if (lm) {
        balance.pts.push([(lm[23].x + lm[24].x) / 2, (lm[23].y + lm[24].y) / 2]);
        balance.shoulderW.push(Math.abs(lm[11].x - lm[12].x));
      }
      setTracking(!!lm, lm ? 'Recording sway' : 'Manual mode · timer only');
      hudTimer.textContent = el.toFixed(1) + ' s';
      metricLabel.textContent = 'Time remaining';
      metricValue.textContent = Math.max(0, balance.duration - el).toFixed(0);
      metricUnit.textContent = '/ 10 s';
      progressFill.style.width = (el / balance.duration) * 100 + '%';
      stageState.textContent = 'Stand as still as possible…';
    } else {
      finishBalance();
    }
  }

  function finishBalance() {
    if (phase === 'done') return;
    phase = 'done';
    const n = balance.pts.length;
    // Average adult biacromial (shoulder) width — used as the in-image
    // scale reference so pixel sway can be expressed in centimetres.
    const SHOULDER_CM = 38.0;
    if (n < 15 || !balance.shoulderW.length) {
      results.balance = {
        name: 'Balance (10 s quiet stance)',
        status: 'insufficient_data',
        duration_seconds: balance.duration,
        rms_sway_cm: null,
        valid: false,
        score: 60, flag: 'review',
        metrics: [
          ['Hold duration', balance.duration.toFixed(0) + ' s', 'balance_duration'],
          ['Sway measurement', 'Insufficient tracking data', 'rms_sway_cm'],
        ],
        summary: 'The hold was completed but body tracking was insufficient to measure sway — retake this test for a valid score.',
      };
    } else {
      const xs = movingAvg(balance.pts.map(p => p[0]), 7);
      const ys = movingAvg(balance.pts.map(p => p[1]), 7);
      const avgShoulderPx = balance.shoulderW.reduce((a, b) => a + b, 0) / balance.shoulderW.length;
      const pxToCm = avgShoulderPx > 0 ? SHOULDER_CM / avgShoulderPx : 0;

      // RMS deviation of the body centre around its mean position, in cm.
      let sumX = 0, sumY = 0;
      for (let i = 0; i < n; i++) { sumX += xs[i]; sumY += ys[i]; }
      const mx = sumX / n, my = sumY / n;
      let sq = 0;
      if (pxToCm > 0) {
        for (let i = 0; i < n; i++) {
          const dx = (xs[i] - mx) * pxToCm;
          const dy = (ys[i] - my) * pxToCm;
          sq += dx * dx + dy * dy;
        }
      }
      const rmsSwayCm = Math.sqrt(sq / n);

      // Path length ratio kept as a descriptive metric only.
      let path = 0;
      for (let i = 1; i < n; i++) path += Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]);
      const pathRatio = avgShoulderPx > 0 ? path / avgShoulderPx : 0;

      // Live score mirrors the final SPPB sub-score (sensor-noise-aware
      // bands) so the card and the combined report can never disagree.
      const pts = rmsSwayCm > 6.0 ? 0 : rmsSwayCm >= 4.5 ? 1 : rmsSwayCm >= 3.0 ? 2 : rmsSwayCm >= 2.0 ? 3 : 4;
      const PTS_SCORE = { 4: 95, 3: 82, 2: 68, 1: 55, 0: 45 };
      const score = PTS_SCORE[pts];

      results.balance = {
        name: 'Balance (10 s quiet stance)',
        status: pxToCm > 0 ? 'complete' : 'insufficient_data',
        duration_seconds: balance.duration,
        rms_sway_cm: pxToCm > 0 ? Number(rmsSwayCm.toFixed(2)) : null,
        valid: pxToCm > 0,
        score: score,
        flag: pts >= 3 ? 'normal_range' : 'review',
        metrics: [
          ['RMS postural sway', pxToCm > 0 ? rmsSwayCm.toFixed(2) + ' cm' : '—', 'rms_sway_cm'],
          ['Sway path (shoulder-width units)', pathRatio.toFixed(2), 'sway_path'],
          ['Hold duration', balance.duration.toFixed(0) + ' s', 'balance_duration'],
          ['Frames analyzed', String(n), 'frames_analyzed'],
        ],
        summary: pxToCm > 0
          ? 'Postural sway of ' + rmsSwayCm.toFixed(2) + ' cm (RMS) over a 10 second hold.'
          : 'Body scale could not be measured — retake with full body visible.',
      };
    }
    markTestDone('balance');
  }

  /* ============================================================
     Stage / navigation UI
     ============================================================ */
  const STAGE_META = {
    chair: {
      title: 'Chair stand test',
      subtitle: '5× sit-to-stand · lower-body strength',
      icon: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 20V9a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v11"/><path d="M5 13h14"/><path d="M8 21v-3M16 21v-3"/></svg>',
      steps: [
        'Place a sturdy chair side-on to the camera — the person’s whole body must be visible.',
        'The person sits upright, feet flat on the floor, arms crossed over the chest.',
        'Click Start test, then stand up fully and sit back down — repeat 5 times.',
        'Repetitions are counted automatically from real body movement. If a repetition is missed, re-run the test (there is no manual counter).',
        'The result records itself after the 5th detected repetition.',
      ],
      metric: ['Reps completed', '0', '/ 5'],
    },
    gait: {
      title: 'Gait speed test',
      subtitle: 'Timed 4 m walk · mobility indicator',
      icon: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="13" cy="4" r="2"/><path d="M13 6l-2 6 3 3 1 6"/><path d="M11 12l-3 2-2 5"/><path d="M14 9l4 2h3"/></svg>',
      steps: [
        'Mark two lines on the floor exactly 4 metres apart (tape works well).',
        'The person stands behind the start line, facing the finish line, walking at their normal pace.',
        'Click Start test at the exact moment they take their first step past the start line — the stopwatch begins.',
        'The instant any part of their body crosses the 4 m line, click Stop & record — speed is calculated instantly.',
      ],
      metric: ['Ready', '—', ''],
    },
    balance: {
      title: 'Balance test',
      subtitle: '10 s quiet stance · postural sway',
      icon: '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2"/><path d="M12 7v5"/><path d="M12 12l-4 8M12 12l4 8"/><path d="M8 14h8"/></svg>',
      steps: [
        'The person stands facing the camera, about 2–3 m away — whole body visible from head to feet.',
        'Feet together (or as close as comfortable), arms relaxed at the sides, eyes open.',
        'Click Start test — after a 1-second ready delay the 10-second hold begins automatically.',
        'Stand perfectly still: no talking, no weight-shifting, eyes on a fixed point ahead.',
        'The test ends by itself after 10 seconds and records the sway score.',
      ],
      metric: ['Time remaining', '10', '/ 10 s'],
    },
  };

  function setTracking(ok, text) {
    hudTracking.classList.toggle('is-tracking', ok);
    hudTracking.classList.toggle('is-searching', !ok);
    hudTrackingText.textContent = text;
  }

  function openTest(test) {
    currentTest = test;
    phase = 'ready';
    const meta = STAGE_META[test];
    $('stage-title').textContent = meta.title;
    $('stage-subtitle').textContent = meta.subtitle;
    $('stage-icon').innerHTML = meta.icon;
    $('stage-steps').innerHTML = meta.steps.map(s => '<li>' + s + '</li>').join('');
    metricLabel.textContent = meta.metric[0];
    metricValue.textContent = meta.metric[1];
    metricUnit.textContent = meta.metric[2];
    hudTimer.textContent = '0.0 s';
    progressFill.style.width = '0%';
    stageState.textContent = 'Ready — follow the instructions, then click Start test.';
    btnStart.hidden = false;
    $('btn-finish').hidden = true;
    btnAbort.hidden = true;
    setupEl.hidden = true;
    stageEl.hidden = false;
    updateRail(test);
    $('remote-url').textContent = location.origin + '/vision/remote';
  }

  function closeStage() {
    phase = 'idle';
    stageEl.hidden = true;
    setupEl.hidden = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function markTestDone(test) {
    $(('card-' + test)).classList.add('is-done');
    $(('status-' + test)).textContent = 'Completed';
    updateRail(null);
    const r = results[test];
    btnAbort.hidden = true;
    $('btn-finish').hidden = true;
    stageState.textContent = '✓ Recorded — ' + r.name + ': score ' + r.score + '/100';
    setTimeout(() => {
      closeStage();
      if (TESTS.every(t => results[t])) showResults();
      else openTest(TESTS.find(t => !results[t]));
    }, 1800);
  }

  function updateRail(activeStep) {
    document.querySelectorAll('#vision-rail .workflow-rail__step').forEach(el => {
      const step = el.dataset.step;
      el.classList.remove('is-active');
      if (step === 'result') {
        el.classList.toggle('is-done', TESTS.every(t => results[t]));
        if (activeStep === null && !resultsEl.hidden) el.classList.add('is-active');
      } else {
        el.classList.toggle('is-done', !!results[step]);
        if (activeStep === step) el.classList.add('is-active');
      }
    });
  }

  /* ============================================================
     Operator actions (keyboard + phone remote) — timing only.
     Repetitions are NEVER injected manually; they must come from
     real detected body movement.
     ============================================================ */
  function opStart() { if (phase === 'ready') btnStart.click(); }
  function opStop() {
    if (phase === 'running' && currentTest === 'gait') stopGait(performance.now());
  }
  function opDone() {
    if (phase !== 'running') return;
    if (currentTest === 'chair') finishChair();
    else if (currentTest === 'gait') stopGait(performance.now());
    else if (currentTest === 'balance') finishBalance();
  }

  document.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    const k = e.key.toLowerCase();
    if (k === 's' || k === ' ') { e.preventDefault(); opStart(); }
    else if (k === 'd') { e.preventDefault(); opDone(); }
    else if (k === 'x') { e.preventDefault(); btnAbort.click(); }
  });

  setInterval(async () => {
    try {
      const r = await fetch('/api/vision/cmd');
      const j = await r.json();
      if (j.action === 'start') opStart();
      else if (j.action === 'stop') opStop();
      else if (j.action === 'done') opDone();
    } catch (e) { /* ignore */ }
  }, 600);

  /* ============================================================
     Card clicks (delegated — always alive)
     ============================================================ */
  document.addEventListener('click', async (e) => {
    const card = e.target.closest('.test-card');
    if (!card) return;
    clearError();
    const test = card.dataset.test;
    if (test === 'chair') resetChair();
    if (test === 'gait') resetGait();
    if (test === 'balance') resetBalance();
    openTest(test);

    if (window.MedhaVisionPose && window.MedhaVisionPose.start) {
      setTracking(false, 'Loading camera & pose model…');
      try {
        await window.MedhaVisionPose.start();
        setTracking(false, 'Camera ready — click Start test');
      } catch (err) {
        const name = err && err.name || '';
        if (name === 'NotAllowedError') {
          showError('Camera permission denied. Click the camera icon in the address bar, allow camera, reload. Tests still work in manual mode.');
        } else if (name === 'NotReadableError') {
          showError('Camera is in use by another app. Running in manual mode.');
        } else {
          showError('Camera/pose tracking unavailable (' + (err.message || name) + '). Running in manual mode — use R to count reps.');
        }
        setTracking(false, 'Manual mode');
      }
    } else {
      setTracking(false, 'Manual mode · pose tracking not loaded');
    }
  });

  btnStart.addEventListener('click', () => {
    if (phase !== 'ready') return;
    phase = 'running';
    frameCount = 0;
    btnStart.hidden = true;
    $('btn-finish').hidden = false;
    $('btn-finish-label').textContent = currentTest === 'gait' ? 'Stop & record' : 'Record result';
    btnAbort.hidden = false;
    chair.tStartedAt = performance.now();
    if (currentTest === 'gait') { gait.tStart = performance.now(); gait.stepTimes = []; }
    if (currentTest === 'balance') { balance.tDetected = null; balance.tStart = null; }
  });

  $('btn-finish').addEventListener('click', opDone);

  btnAbort.addEventListener('click', () => {
    closeStage();
  });

  $('camera-retry').addEventListener('click', () => location.reload());
  $('btn-new-assessment').addEventListener('click', () => location.reload());

  /* ============================================================
     Results & Metric Metadata
     ============================================================ */
  const TEST_INFO = {
    chair: {
      meaning: 'Lower-body strength',
      ref: 'Healthy: 5 reps in ≤ 12 s',
      art: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M14 6v16h20"/><path d="M14 22v20M34 22v20M14 30h20"/><circle cx="24" cy="10" r="3.4" fill="currentColor" stroke="none"/></svg>',
    },
    gait: {
      meaning: 'Mobility · fall-risk indicator',
      ref: 'Healthy: ≥ 1.0 m/s',
      art: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="26" cy="7" r="3.4" fill="currentColor" stroke="none"/><path d="M26 11v13l-5 12M26 24l6 11"/><path d="M26 15l-8 6M26 15l9 5"/></svg>',
    },
    balance: {
      meaning: 'Postural stability',
      ref: 'Healthy: minimal sway over 10 s',
      art: '<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="24" cy="7" r="3.4" fill="currentColor" stroke="none"/><path d="M24 11v14l-6 14M24 25l6 14"/><path d="M24 15l-8 7M24 15l8 7"/><ellipse cx="24" cy="43" rx="12" ry="2.6" opacity=".45"/></svg>',
    },
  };

  const METRIC_META = {
    // Chair Stand
    'duration_seconds': {
      tag: 'Primary',
      explanation: 'Total time required to complete 5 sit-to-stand repetitions — primary clinical performance measure. AWGS 2019 uses ≥12s as a low physical-performance criterion.'
    },
    'repetition_count': {
      tag: 'Descriptive',
      explanation: 'Number of correctly detected stand-sit cycles — confirms the test was completed as standardized; not itself a sarcopenia marker.'
    },
    'rise_time_mean': {
      tag: 'Supporting',
      explanation: 'Average time to move from sitting to standing — reflects lower-limb functional strength and power.'
    },
    'sit_time_mean': {
      tag: 'Supporting',
      explanation: 'Average time to move from standing to sitting — reflects controlled eccentric movement and lower-limb control.'
    },
    'knee_angle_min': {
      tag: 'Descriptive',
      explanation: 'Minimum knee angle reached during the movement — describes knee flexion and movement strategy; not sarcopenia-specific on its own.'
    },
    'knee_angle_range': {
      tag: 'Descriptive',
      explanation: 'Difference between max and min knee angle per repetition — describes movement amplitude and consistency.'
    },
    'trunk_inclination_max': {
      tag: 'Supporting',
      explanation: 'Maximum forward trunk lean while rising — excessive lean can indicate a compensatory strategy when standing is difficult.'
    },
    'hip_vertical_displacement': {
      tag: 'Descriptive',
      explanation: 'Vertical hip movement from seated to standing — validates that a complete stand occurred.'
    },
    'rise_velocity': {
      tag: 'Supporting',
      explanation: 'Speed of upward body movement while standing — supportive indicator of lower-limb power.'
    },
    'repetition_time_variability': {
      tag: 'Descriptive',
      explanation: 'Variation in completion time across the 5 reps — increasing variability may indicate fatigue or reduced functional reserve.'
    },
    'final_to_first_rep_ratio': {
      tag: 'Descriptive',
      explanation: 'Final repetition time divided by first repetition time — shows how much performance slows over the test, an exploratory fatigue indicator.'
    },

    // Gait Speed
    'gait_speed_mps': {
      tag: 'Primary',
      explanation: 'Walking speed (distance ÷ time) — primary clinical gait measure. AWGS 2019 uses <1.0 m/s as a low physical-performance threshold.'
    },
    'gait_duration': {
      tag: 'Supporting',
      explanation: 'Time to walk the standardized 4-meter distance — direct measure of walking performance.'
    },
    'step_time_variability': {
      tag: 'Supporting',
      explanation: 'Variation in time between steps — greater variability may indicate impaired gait control or fall risk.'
    },
    'step_symmetry': {
      tag: 'Supporting',
      explanation: 'Difference between left/right step timing or length — major asymmetry may suggest neurological, orthopedic, or pain-related issues rather than sarcopenia alone.'
    },
    'step_count': {
      tag: 'Descriptive',
      explanation: 'Total steps detected during the walk — higher step count over the same distance can indicate shorter steps.'
    },
    'cadence_spm': {
      tag: 'Descriptive',
      explanation: 'Steps taken per minute — describes walking rhythm and stepping frequency.'
    },
    'step_time_mean': {
      tag: 'Descriptive',
      explanation: 'Average time between consecutive steps — measures temporal gait pattern.'
    },
    'step_length_left': {
      tag: 'Descriptive',
      explanation: 'Estimated distance covered by the left step (requires camera calibration for real-world accuracy).'
    },
    'step_length_right': {
      tag: 'Descriptive',
      explanation: 'Estimated distance covered by the right step.'
    },
    'trajectory_deviation': {
      tag: 'Descriptive',
      explanation: 'Deviation of the walking path from a straight line — indicates directional control and dynamic stability; more relevant to fall risk than sarcopenia specifically.'
    },
    'lateral_sway': {
      tag: 'Descriptive',
      explanation: 'Side-to-side body displacement while walking — indicates dynamic postural stability.'
    },
    'walking_hesitation_count': {
      tag: 'Descriptive',
      explanation: 'Number of detected stops or hesitations during the walk — may reflect mobility impairment, though possibly from non-sarcopenia causes (neurological/orthopedic).'
    },

    // Balance (No importance tags)
    'rms_sway_cm': {
      explanation: 'Root-mean-square postural sway — overall stability, lower is better'
    },
    'sway_path': {
      explanation: 'Root-mean-square postural sway — overall stability, lower is better'
    },
    'balance_duration': {
      explanation: 'Actual time the stance was held (target: 10s)'
    },
    'ap_sway_cm': {
      explanation: 'Forward-backward (anterior-posterior) sway'
    },
    'ml_sway_cm': {
      explanation: 'Side-to-side (medio-lateral) sway — stronger fall-risk predictor than AP sway'
    },
    'max_sway_cm': {
      explanation: 'Peak single-moment deviation — captures near-loss-of-balance instances'
    },
    'sway_velocity': {
      explanation: 'Average speed of postural correction movements'
    },
    'stability_index': {
      explanation: 'Internal composite stability score (0-100, higher = more stable) — screening proxy, not a clinical index'
    }
  };

  function animateNumber(el, target) {
    const dur = 900, t0 = performance.now();
    function tick(t) {
      const k = Math.min(1, (t - t0) / dur);
      el.textContent = Math.round(target * (1 - Math.pow(1 - k, 3)));
      if (k < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  function showResults() {
    setupEl.hidden = true;
    stageEl.hidden = true;
    resultsEl.hidden = false;
    updateRail(null);

    const sppbRes = window.SPPB ? window.SPPB.assess(results) : null;
    const risk100 = sppbRes ? sppbRes.risk100 : null;
    const band = sppbRes ? sppbRes.band : 'incomplete';

    const ring = $('score-ring-fill');
    const C = 2 * Math.PI * 52;

    if (risk100 !== null) {
      setTimeout(() => { ring.style.strokeDashoffset = C * (1 - risk100 / 100); }, 80);
      ring.style.stroke = barColor(100 - risk100);
      document.querySelector('.score-banner').style.borderLeftColor = barColor(100 - risk100);
      animateNumber($('overall-score'), risk100);
    } else {
      $('overall-score').textContent = '—';
      ring.style.strokeDashoffset = C;
      document.querySelector('.score-banner').style.borderLeftColor = 'var(--c-amber)';
    }

    $('overall-label').textContent = 'SPPB Total: ' + (sppbRes ? sppbRes.sppbDisplay : 'Assessment incomplete');

    const badgeEl = $('overall-risk-badge');
    if (badgeEl) {
      if (band === 'low') badgeEl.innerHTML = '<span class="flag flag--normal">Low Risk</span>';
      else if (band === 'moderate') badgeEl.innerHTML = '<span class="flag flag--review">Moderate Risk</span>';
      else if (band === 'high') badgeEl.innerHTML = '<span class="flag flag--danger">High Risk</span>';
      else badgeEl.innerHTML = '<span class="flag flag--incomplete">Incomplete</span>';
    }

    const pillsEl = $('subscores-pill-grid');
    if (pillsEl && sppbRes) {
      const cSub = sppbRes.subScores.chair;
      const gSub = sppbRes.subScores.gait;
      const bSub = sppbRes.subScores.balance;

      const chairStr = cSub.invalid ? 'Incomplete' : cSub.pts + '/4';
      const gaitStr = gSub.invalid ? 'Incomplete' : gSub.pts + '/4';
      const balStr = bSub.invalid ? 'Incomplete' : bSub.pts + '/4 (screening proxy)';

      pillsEl.innerHTML =
        '<span class="subscore-pill ' + (cSub.invalid ? 'is-incomplete' : '') + '">Chair Stand: <strong>' + chairStr + '</strong></span>' +
        '<span class="subscore-pill ' + (gSub.invalid ? 'is-incomplete' : '') + '">Gait Speed: <strong>' + gaitStr + '</strong></span>' +
        '<span class="subscore-pill ' + (bSub.invalid ? 'is-incomplete' : '') + '">Balance: <strong>' + balStr + '</strong></span>';
    }

    $('overall-hint').textContent = sppbRes && sppbRes.summaryText
      ? sppbRes.summaryText
      : 'Screening result summary based on functional mobility tests.';

    /* Render test result cards */
    const cardsEl = $('result-cards');
    cardsEl.innerHTML = '';

    for (const t of TESTS) {
      const r = results[t];
      const info = TEST_INFO[t];
      const sub = sppbRes ? sppbRes.subScores[t] : { invalid: false, pts: 0 };

      const subBadgeHtml = sub.invalid
        ? '<span class="subscore-badge is-incomplete">Sub-score: Incomplete</span>'
        : '<span class="subscore-badge">Sub-score: ' + sub.pts + ' / 4' + (t === 'balance' ? ' (proxy)' : '') + '</span>';

      const warningHtml = sub.invalid
        ? '<div class="test-warning-banner"><svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.8L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg><span>Test incomplete — please re-run</span></div>'
        : '';

      let linesHtml = '';
      for (const item of r.metrics) {
        const meta = METRIC_META[item[2]] || METRIC_META[item[0]] || null;
        const tagHtml = meta && meta.tag ? '<span class="tag tag--' + meta.tag.toLowerCase() + '">' + meta.tag + '</span>' : '';
        const infoBtnHtml = '<button type="button" class="metric-info-btn" aria-label="Information about ' + item[0] + '" tabindex="-1">' +
          '<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
          '<circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11 12h1v4h1"/></svg></button>';
        const explanationHtml = meta && meta.explanation ? '<div class="metric-explanation" hidden>' + meta.explanation + '</div>' : '';

        linesHtml +=
          '<div class="metric-row-item">' +
          '<div class="metric-row-main" tabindex="0" role="button" aria-expanded="false" aria-label="' + item[0] + ' metric details">' +
          '<div class="metric-row-left">' +
          '<span class="metric-label-text">' + item[0] + '</span>' +
          infoBtnHtml +
          tagHtml +
          '</div>' +
          '<span class="metric-value-text">' + item[1] + '</span>' +
          '</div>' +
          explanationHtml +
          '</div>';
      }

      cardsEl.insertAdjacentHTML('beforeend',
        '<section class="card vision-result-card">' +
        '<div class="card__header"><div class="card__header-title">' +
        '<div class="card__icon card__icon--art">' + info.art + '</div>' +
        '<div><h2>' + r.name + '</h2><span class="subtitle">' + info.meaning + '</span></div>' +
        '</div></div><div class="card__body">' +
        '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">' +
        subBadgeHtml +
        '</div>' +
        warningHtml +
        '<div style="margin-top:10px;">' + linesHtml + '</div>' +
        '<div class="result-ref"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8h.01M11 12h1v4h1"/></svg>' + info.ref + '</div>' +
        '</div></section>');
    }

    let dynamicInterpretation = '';
    if (sppbRes && sppbRes.validMax > 0) {
      const cPts = sppbRes.subScores.chair.pts;
      const gPts = sppbRes.subScores.gait.pts;
      const bPts = sppbRes.subScores.balance.pts;

      const lowScores = [];
      if (cPts !== null && cPts <= 2) lowScores.push('chair-stand repetition time');
      if (gPts !== null && gPts <= 2) lowScores.push('gait speed velocity');
      if (bPts !== null && bPts <= 2) lowScores.push('postural sway control');

      if (lowScores.length === 0) {
        dynamicInterpretation = 'All completed mobility tests demonstrate performance within healthy screening thresholds.';
      } else {
        dynamicInterpretation = lowScores.join(' and ') + ' contribute most to the current functional screening risk flag.';
      }
    } else {
      dynamicInterpretation = 'Assessment incomplete — re-run pending tests to generate functional mobility screening interpretation.';
    }

    $('result-explanation').innerHTML =
      '<p><strong>' + dynamicInterpretation + '</strong></p>' +
      '<p>' + (sppbRes ? sppbRes.summaryText : '') + '</p>' +
      '<p style="font-size:12.5px;color:var(--c-muted);margin-top:8px;">MEDHA Vision evaluates functional mobility screening proxy indicators for sarcopenia and fall risk. Stance balance is measured via continuous sway proxy, not the standard SPPB step progression.</p>';

    if (sppbRes) {
      try {
        fetch('/api/vision/result', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sppb_total: sppbRes.totalPts,
            sppb_chair: sppbRes.subScores.chair.pts,
            sppb_gait: sppbRes.subScores.gait.pts,
            sppb_balance: sppbRes.subScores.balance.pts,
            risk_100: sppbRes.risk100,
            band: sppbRes.band,
            sppb_display: sppbRes.sppbDisplay,
            incomplete: sppbRes.missing.length ? sppbRes.missing.join(', ') : null,
            detail: results
          })
        }).catch(() => {});
      } catch (e) {}
    }

    /* Guided flow — reveal the button to the combined report once every
       test has been attempted and scored. */
    const flowContinue = $('flow-continue');
    if (flowContinue) flowContinue.hidden = false;
  }

  /* Delegated metric explanation interactive listeners */
  document.addEventListener('click', (e) => {
    const rowMain = e.target.closest('.metric-row-main');
    if (!rowMain) return;
    const item = rowMain.closest('.metric-row-item');
    if (!item) return;
    const exp = item.querySelector('.metric-explanation');
    if (exp) {
      const isHidden = exp.hidden;
      exp.hidden = !isHidden;
      rowMain.setAttribute('aria-expanded', isHidden ? 'true' : 'false');
    }
  });

  document.addEventListener('mouseover', (e) => {
    const rowMain = e.target.closest('.metric-row-main');
    if (!rowMain) return;
    const item = rowMain.closest('.metric-row-item');
    if (!item) return;
    const exp = item.querySelector('.metric-explanation');
    if (exp && exp.hidden) {
      exp.hidden = false;
      rowMain.setAttribute('aria-expanded', 'true');
    }
  });

  document.addEventListener('mouseout', (e) => {
    const rowMain = e.target.closest('.metric-row-main');
    if (!rowMain) return;
    const item = rowMain.closest('.metric-row-item');
    if (!item) return;
    const related = e.relatedTarget;
    if (related && item.contains(related)) return;
    const exp = item.querySelector('.metric-explanation');
    if (exp && !exp.hidden) {
      exp.hidden = true;
      rowMain.setAttribute('aria-expanded', 'false');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('metric-row-main')) {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.target.click();
      }
    }
  });

  /* ============================================================
     Landmark bridge — the pose module feeds frames in here
     ============================================================ */
  window.visionOnLandmarks = function (lm, now) {
    frameCount++;
    if (phase !== 'running') {
      if (lm) setTracking(true, 'Person detected — click Start test');
      return;
    }
    if (currentTest === 'chair') chairFrame(now, lm);
    else if (currentTest === 'gait') gaitFrame(now, lm);
    else if (currentTest === 'balance') balanceFrame(now, lm);
  };

  window.VisionApp = { showError: showError, clearError: clearError };

  $('remote-url').textContent = location.origin + '/vision/remote';
})();
