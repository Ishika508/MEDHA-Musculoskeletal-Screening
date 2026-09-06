/* ============================================================
   MEDHA Vision — OPTIONAL pose tracking module.

   If this file or the MediaPipe runtime fails to load for any
   reason, the assessment page keeps working in manual mode
   (vision_app.js is fully self-sufficient). This module only:
     1. opens the camera
     2. loads the pose landmarker (GPU, falling back to CPU)
     3. draws the skeleton overlay
     4. feeds landmarks to window.visionOnLandmarks()
   ============================================================ */
'use strict';

let started = false;

async function start() {
  if (started) return;
  const { FilesetResolver, PoseLandmarker } = await import(
    '/static/vendor/mediapipe/vision_bundle.mjs'
  );

  const video = document.getElementById('cam');
  const canvas = document.getElementById('overlay');
  const ctx = canvas.getContext('2d');

  /* camera */
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
  video.srcObject = stream;
  await new Promise((res) => { video.onloadedmetadata = res; });
  canvas.width = video.videoWidth || 1280;
  canvas.height = video.videoHeight || 720;

  /* model — GPU first, CPU fallback */
  const fileset = await FilesetResolver.forVisionTasks('/static/vendor/mediapipe/');
  const makeOpts = (delegate) => ({
    baseOptions: { modelAssetPath: '/static/models/pose_landmarker_full.task', delegate },
    runningMode: 'VIDEO',
    numPoses: 1,
  });
  let landmarker;
  try {
    landmarker = await PoseLandmarker.createFromOptions(fileset, makeOpts('GPU'));
  } catch (e) {
    landmarker = await PoseLandmarker.createFromOptions(fileset, makeOpts('CPU'));
  }

  function drawSkeleton(lm) {
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (!lm) return;
    const CONN = PoseLandmarker.POSE_CONNECTIONS || [];
    ctx.lineWidth = Math.max(2, w / 500);
    ctx.strokeStyle = 'rgba(53, 208, 127, 0.9)';
    ctx.beginPath();
    for (const pair of CONN) {
      const p1 = lm[pair[0]], p2 = lm[pair[1]];
      if (!p1 || !p2 || p1.visibility < 0.4 || p2.visibility < 0.4) continue;
      ctx.moveTo(p1.x * w, p1.y * h);
      ctx.lineTo(p2.x * w, p2.y * h);
    }
    ctx.stroke();
    ctx.fillStyle = 'rgba(232, 244, 255, 0.95)';
    for (const p of lm) {
      if (p.visibility < 0.5) continue;
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, Math.max(2.5, w / 320), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  let lastVideoTime = -1;
  let failures = 0;

  function loop() {
    requestAnimationFrame(loop);
    if (video.readyState < 2) return;
    if (video.currentTime === lastVideoTime) return;
    lastVideoTime = video.currentTime;
    const now = performance.now();

    let res = null;
    try {
      res = landmarker.detectForVideo(video, now);
    } catch (e) {
      failures += 1;
      if (failures > 60) return; /* give up silently — manual mode continues */
      return;
    }
    const lm = res && res.landmarks && res.landmarks[0] ? res.landmarks[0] : null;
    drawSkeleton(lm);
    if (typeof window.visionOnLandmarks === 'function') {
      window.visionOnLandmarks(lm, now);
    }
  }
  loop();

  started = true;
}

window.MedhaVisionPose = { start: start };
