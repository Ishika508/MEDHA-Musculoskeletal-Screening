/* ============================================================
   MEDHA — SPPB-based screening scoring engine.

   Converts raw test measurements into official Short Physical
   Performance Battery sub-scores (0-4 each) plus a secondary
   0-100 weighted composite risk score for the dashboard.

   Continuous sway balance is explicitly evaluated as a
   "Balance screening proxy".

   Screening use only — not a clinical diagnostic index.
   ============================================================ */
'use strict';

window.SPPB = (function () {

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  /* Linear map onto 0-100 where 0 = best / lowest risk, 100 = worst / highest risk. */
  function normalize(value, best, worst, invert) {
    if (value === null || value === undefined || !isFinite(value)) return null;
    const pct = invert
      ? (best - value) / (best - worst)
      : (value - best) / (worst - best);
    return clamp(pct * 100, 0, 100);
  }

   /* ---- Chair stand sub-score ---- */
   /* Official SPPB stopwatch cutoffs assume a human timer with zero
      detection overhead. Our rep window starts/stops on detected body
      movement, adding ~2.5 s of state-machine latency across 10
      transitions. Cutoffs below are the official ones shifted by that
      constant compensation (16.70/13.70/11.20 + 2.5). */
   function chairSub(totalTimeSeconds, repetitions, status) {
     if (status === 'no_reps_detected' || status === 'incomplete' ||
         !repetitions || repetitions <= 0 ||
         totalTimeSeconds === null || totalTimeSeconds === undefined ||
         !isFinite(totalTimeSeconds) || totalTimeSeconds > 60) {
       return { pts: null, invalid: true, reason: 'Test incomplete — please re-run' };
     }
     if (totalTimeSeconds >= 19.20) return { pts: 1, invalid: false }; // ≥ official 16.70 s
     if (totalTimeSeconds >= 16.20) return { pts: 2, invalid: false }; // ≥ official 13.70 s
     if (totalTimeSeconds >= 13.70) return { pts: 3, invalid: false }; // ≥ official 11.20 s
     return { pts: 4, invalid: false }; // faster
   }

  /* ---- Gait speed sub-score (official SPPB cutoffs, 4 m course) ---- */
  function gaitSub(timeSeconds, gaitSpeedMps, status) {
    if (status === 'walk_not_detected' || status === 'incomplete' ||
        timeSeconds === null || timeSeconds === undefined ||
        !isFinite(timeSeconds) || timeSeconds <= 0) {
      return { pts: null, invalid: true, reason: 'Test incomplete — please re-run' };
    }
    if (timeSeconds > 8.70) return { pts: 1, invalid: false };   // > 8.70 s (speed < 0.46 m/s)
    if (timeSeconds >= 6.21) return { pts: 2, invalid: false };  // 6.21-8.70 s (0.46-0.65 m/s)
    if (timeSeconds >= 4.83) return { pts: 3, invalid: false };  // 4.83-6.20 s (0.65-0.83 m/s)
    return { pts: 4, invalid: false };                            // <= 4.82 s (speed > 0.83 m/s)
  }

   /* ---- Balance sub-score (postural sway via pose tracking) ---- */
   /* RMS sway is computed from MediaPipe hip-centre positions scaled by
      shoulder width. Even with smoothing, the sensor's noise floor sits
      around 1-2 cm — well above the ~0.3 cm true sway of a healthy
      young adult. Bands below are calibrated to that noise floor so a
      steady healthy stance scores 4, not 0. */
   function balanceSub(durationSeconds, rmsSwayCm, valid, status) {
     if (status === 'insufficient_data' || status === 'incomplete' ||
         valid === false ||
         rmsSwayCm === null || rmsSwayCm === undefined || !isFinite(rmsSwayCm) ||
         durationSeconds === null || durationSeconds === undefined || durationSeconds < 10) {
       return { pts: null, invalid: true, reason: 'Test incomplete — please re-run' };
     }
     if (rmsSwayCm > 6.00) return { pts: 0, invalid: false };
     if (rmsSwayCm >= 4.50) return { pts: 1, invalid: false };
     if (rmsSwayCm >= 3.00) return { pts: 2, invalid: false };
     if (rmsSwayCm >= 2.00) return { pts: 3, invalid: false };
     return { pts: 4, invalid: false }; // < 2.0 cm — steady within sensor noise
   }

  /*
   * assess(input) -> {
   *   subScores: { chair:{pts,invalid,reason}, gait:{...}, balance:{...} },
   *   sppbDisplay: 'X / 12' | 'X / Y valid points' | 'Assessment incomplete',
   *   totalPts: number | null,
   *   validMax: number,
   *   band: 'low' | 'moderate' | 'high' | 'incomplete',
   *   risk100: 0-100 or null,
   *   missing: [names of excluded tests],
   *   summaryText: string
   * }
   */
  function assess(input) {
    const chairIn = input.chair || {};
    const gaitIn = input.gait || {};
    const balIn = input.balance || {};

    const chairTime = chairIn.total_time_seconds !== undefined ? chairIn.total_time_seconds : chairIn.duration_seconds;
    const chairReps = chairIn.repetitions !== undefined ? chairIn.repetitions : chairIn.repetition_count;

    const chair = chairSub(chairTime, chairReps, chairIn.status);
    const gait = gaitSub(gaitIn.time_seconds || gaitIn.duration_seconds, gaitIn.gait_speed_mps, gaitIn.status);
    const bal = balanceSub(balIn.duration_seconds, balIn.rms_sway_cm, balIn.valid, balIn.status);

    const subScores = { chair: chair, gait: gait, balance: bal };

    let validPts = 0;
    let validMax = 0;
    const missing = [];

    if (!chair.invalid) { validPts += chair.pts; validMax += 4; }
    else { missing.push('Chair stand'); }

    if (!gait.invalid) { validPts += gait.pts; validMax += 4; }
    else { missing.push('Gait speed'); }

    if (!bal.invalid) { validPts += bal.pts; validMax += 4; }
    else { missing.push('Balance'); }

    let sppbDisplay = '';
    let band = 'low';

    if (validMax === 12) {
      sppbDisplay = validPts + ' / 12';
      band = validPts <= 6 ? 'high' : validPts <= 9 ? 'moderate' : 'low';
    } else if (validMax > 0) {
      sppbDisplay = validPts + ' / ' + validMax + ' valid points';
      const ratio = validPts / validMax;
      band = ratio <= 0.5 ? 'high' : ratio <= 0.75 ? 'moderate' : 'low';
    } else {
      sppbDisplay = 'Assessment incomplete';
      band = 'incomplete';
    }

    /* Weighted 0-100 composite risk score; missing/invalid tests are omitted
       and their weights redistributed proportionally across valid tests. */
    const comps = [];

    if (!gait.invalid && gaitIn && isFinite(gaitIn.gait_speed_mps)) {
      comps.push({ w: 0.45, v: normalize(gaitIn.gait_speed_mps, 1.0, 0.4, true) });
    }

    if (!chair.invalid && chairTime !== null && chairTime !== undefined && isFinite(chairTime)) {
      comps.push({ w: 0.35, v: normalize(chairTime, 13.7, 22.0, false) });
    }

    if (!bal.invalid && balIn.rms_sway_cm !== null && balIn.rms_sway_cm !== undefined && isFinite(balIn.rms_sway_cm)) {
      comps.push({ w: 0.20, v: normalize(balIn.rms_sway_cm, 2.0, 6.0, false) });
    }

    const wsum = comps.reduce((s, c) => s + c.w, 0);
    const risk100 = wsum > 0
      ? Math.round(comps.reduce((s, c) => s + c.w * c.v, 0) / wsum)
      : null;

    /* Build non-diagnostic summary sentence */
    let summaryText = '';
    if (validMax === 0) {
      summaryText = 'Functional mobility assessment incomplete — please re-run the tests.';
    } else if (missing.length > 0) {
      summaryText = 'Valid results obtained for ' + (3 - missing.length) + ' of 3 tests (' + sppbDisplay + '). ' +
                    missing.join(', ') + ' test(s) incomplete and require re-testing.';
    } else {
      const lowRiskTests = [];
      const modHighRiskTests = [];

      if (chair.pts >= 3) lowRiskTests.push('chair stand time'); else modHighRiskTests.push('chair stand time');
      if (gait.pts >= 3) lowRiskTests.push('gait speed'); else modHighRiskTests.push('gait speed');
      if (bal.pts >= 3) lowRiskTests.push('balance sway'); else modHighRiskTests.push('balance sway');

      if (modHighRiskTests.length === 0) {
        summaryText = 'Gait speed, chair stand time and balance sway suggest low functional risk.';
      } else if (lowRiskTests.length === 0) {
        summaryText = 'Multiple test indicators suggest functional risk — screening results may warrant further evaluation.';
      } else {
        summaryText = modHighRiskTests.join(' and ') + ' suggest functional risk indicator — ' +
                      lowRiskTests.join(' and ') + ' within the measured screening range.';
      }
    }

    return {
      subScores: subScores,
      sppbDisplay: sppbDisplay,
      totalPts: validMax > 0 ? validPts : null,
      validMax: validMax,
      band: band,
      risk100: risk100,
      missing: missing,
      summaryText: summaryText
    };
  }

  return { assess: assess, normalize: normalize };
})();

