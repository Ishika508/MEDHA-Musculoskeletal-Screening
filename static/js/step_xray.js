/* MEDHA — X-ray upload step: preview + analyze gating. */
(function () {
  'use strict';

  var uploader = document.getElementById('uploader');
  if (!uploader) return;

  var fileInput = document.getElementById('xray');
  var preview = document.getElementById('uploader-preview');
  var previewImg = document.getElementById('uploader-preview-img');
  var previewName = document.getElementById('uploader-preview-name');
  var previewSize = document.getElementById('uploader-preview-size');
  var removeBtn = document.getElementById('uploader-preview-remove');
  var errorXray = document.getElementById('error-xray');
  var analyzeBtn = document.getElementById('analyze-btn');

  function formatSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(1) + ' MB';
  }

  function handleFile(file) {
    if (!file) return;
    if (!/\.(jpe?g|png)$/i.test(file.name)) {
      errorXray.textContent = 'Only JPG, JPEG or PNG images are supported.';
      fileInput.value = '';
      if (analyzeBtn) analyzeBtn.disabled = true;
      return;
    }
    errorXray.textContent = '';
    previewName.textContent = file.name;
    previewSize.textContent = formatSize(file.size);
    var reader = new FileReader();
    reader.onload = function (e) {
      previewImg.src = e.target.result;
    };
    reader.readAsDataURL(file);
    preview.hidden = false;
    uploader.style.display = 'none';
    if (analyzeBtn) analyzeBtn.disabled = false;
  }

  function clearSelected() {
    fileInput.value = '';
    previewImg.src = '';
    preview.hidden = true;
    uploader.style.display = '';
    errorXray.textContent = '';
    if (analyzeBtn) analyzeBtn.disabled = true;
  }

  fileInput.addEventListener('change', function () {
    handleFile(fileInput.files && fileInput.files[0]);
  });

  removeBtn.addEventListener('click', clearSelected);

  ['dragenter', 'dragover'].forEach(function (name) {
    uploader.addEventListener(name, function (e) {
      e.preventDefault();
      uploader.classList.add('is-dragover');
    });
  });
  ['dragleave', 'drop'].forEach(function (name) {
    uploader.addEventListener(name, function (e) {
      e.preventDefault();
      uploader.classList.remove('is-dragover');
    });
  });
  uploader.addEventListener('drop', function (e) {
    if (e.dataTransfer && e.dataTransfer.files.length) {
      handleFile(e.dataTransfer.files[0]);
    }
  });
  uploader.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });

  /* Progress feedback while the model runs */
  var form = document.getElementById('xray-form');
  form.addEventListener('submit', function () {
    var btn = document.getElementById('analyze-btn');
    var progress = document.getElementById('run-progress');
    if (btn) btn.disabled = true;
    if (progress) progress.hidden = false;
  });
})();
