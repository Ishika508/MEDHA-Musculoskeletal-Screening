"""MEDHA — knee X-ray classification via the on-device TFLite/LiteRT model.

Contract
--------
    classify_xray(image_path) -> (class_name, confidence)
    model_status()            -> human-readable status string
    model_available()         -> True when the real on-device model is loaded

Class names: normal, osteopenia, osteoporosis.
Confidence is a float in [0, 1].

Integrity note
--------------
There is deliberately NO synthetic / demo fallback classifier. If the real
``medha_model.tflite`` or its runtime is unavailable, classify_xray raises
ModelUnavailableError so the UI can show an explicit error instead of a
fabricated result. Screening outputs must always come from the real model.

The model file ``medha_model.tflite`` (224x224x3 float32 input, 1x3 output)
is loaded through LiteRT when available:
    pip install ai-edge-litert
"""

import os

import numpy as np
from PIL import Image

MODEL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                          "medha_model.tflite")
CLASSES = ["normal", "osteopenia", "osteoporosis"]

_interpreter = None
_unavailable_reason = ""


class ModelUnavailableError(RuntimeError):
    """Raised when the real classifier cannot produce a result."""


def _try_load_interpreter():
    """Return an interpreter instance or None."""
    # ai-edge-litert exposes Interpreter inside the .interpreter submodule.
    try:
        from ai_edge_litert.interpreter import Interpreter  # noqa: PLC0415
        return Interpreter(model_path=MODEL_PATH)
    except Exception:
        pass
    try:
        from tflite_runtime.interpreter import Interpreter  # noqa: PLC0415
        return Interpreter(model_path=MODEL_PATH)
    except Exception:
        pass
    try:
        from tensorflow.lite.python.interpreter import Interpreter  # noqa: PLC0415
        return Interpreter(model_path=MODEL_PATH)
    except Exception:
        return None


def _init_model():
    global _interpreter, _unavailable_reason
    if not os.path.exists(MODEL_PATH):
        _unavailable_reason = (
            "medha_model.tflite was not found next to app.py"
        )
        return
    interpreter = _try_load_interpreter()
    if interpreter is None:
        _unavailable_reason = (
            "no LiteRT runtime available — run: pip install ai-edge-litert"
        )
        return
    try:
        interpreter.allocate_tensors()
        in_det = interpreter.get_input_details()
        out_det = interpreter.get_output_details()
        expected = [1, 224, 224, 3]
        if list(in_det[0]["shape"]) != expected:
            _unavailable_reason = (
                f"unexpected model input shape {list(in_det[0]['shape'])}"
            )
            return
        if list(out_det[0]["shape"]) != [1, len(CLASSES)]:
            _unavailable_reason = (
                f"unexpected model output shape {list(out_det[0]['shape'])}"
            )
            return
        _interpreter = interpreter
    except Exception as exc:  # noqa: BLE001
        _unavailable_reason = f"model could not be initialised ({exc})"


def _preprocess(image_path):
    image = Image.open(image_path).convert("RGB")
    image = image.resize((224, 224))
    arr = np.asarray(image, dtype=np.float32)
    arr = arr / 127.5 - 1.0  # matches MobileNetV2-style normalisation
    return np.expand_dims(arr, axis=0)


def classify_xray(image_path):
    """Return (class_name, confidence) using ONLY the real on-device model.

    Raises ModelUnavailableError when the model/runtime is missing so no
    fabricated screening result can ever be produced.
    """
    if _interpreter is None:
        raise ModelUnavailableError(
            "X-ray analysis is unavailable on this machine "
            f"({_unavailable_reason}). No screening result will be generated."
        )

    input_details = _interpreter.get_input_details()
    output_details = _interpreter.get_output_details()

    tensor = _preprocess(image_path)
    _interpreter.set_tensor(input_details[0]["index"], tensor)
    _interpreter.invoke()

    scores = np.asarray(
        _interpreter.get_tensor(output_details[0]["index"])[0], dtype=np.float32
    )
    total = float(scores.sum())
    if not np.isfinite(scores).all() or total <= 0:
        raise ModelUnavailableError("The model returned an invalid output.")

    index = int(np.argmax(scores))
    confidence = float(scores[index] / max(total, 1e-9))  # normalise to [0,1]
    return CLASSES[index], round(min(max(confidence, 0.0), 1.0), 4)


def model_status():
    """Human-readable status used by the UI / logs."""
    if _interpreter is not None:
        return "on-device model active"
    if _unavailable_reason:
        return f"real model unavailable ({_unavailable_reason})"
    return "classifier not initialised"


def model_available():
    """True only when the real TFLite model is loaded and usable."""
    return _interpreter is not None


# Initialise once at import time.
_init_model()
