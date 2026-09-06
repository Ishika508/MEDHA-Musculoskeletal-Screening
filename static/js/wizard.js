/* MEDHA — patient details step: light client-side validation. */
(function () {
  'use strict';

  var form = document.getElementById('details-form');
  if (!form) return;

  function setError(id, message) {
    var el = document.getElementById(id);
    if (el) el.textContent = message;
  }

  form.addEventListener('submit', function (e) {
    var ok = true;

    var patientId = document.getElementById('patient_id').value.trim();
    var sex = document.getElementById('sex').value;
    var height = document.getElementById('height_cm').value.trim();
    var weight = document.getElementById('weight_kg').value.trim();

    setError('error-patient_id', '');
    setError('error-sex', '');
    setError('error-height', '');
    setError('error-weight', '');

    if (!patientId) {
      setError('error-patient_id', 'Patient ID is required.');
      ok = false;
    }
    if (!sex) {
      setError('error-sex', 'Please select a sex.');
      ok = false;
    }
    if (height && (isNaN(Number(height)) || Number(height) < 50 || Number(height) > 272)) {
      setError('error-height', 'Height must be between 50 and 272 cm.');
      ok = false;
    }
    if (weight && (isNaN(Number(weight)) || Number(weight) < 2 || Number(weight) > 350)) {
      setError('error-weight', 'Weight must be between 2 and 350 kg.');
      ok = false;
    }

    if (!ok) e.preventDefault();
  });
})();
