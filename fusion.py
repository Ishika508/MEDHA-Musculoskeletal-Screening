"""MEDHA — fusion of X-ray class + grip strength + sex into a risk level.

Output levels: Low / Moderate / High.
This is screening support logic, not a medical diagnostic rule set.
"""

CLASS_WEIGHT = {
    "normal": 0,
    "osteopenia": 1,
    "osteoporosis": 2,
}

# Grip-strength thresholds (kg). "low" = below the EWGSOP2 low-grip
# cutoff (men 27 kg, women 16 kg); between low and high is a moderate band.
GRIP_THRESHOLDS = {
    "Female": {"low": 16.0, "high": 26.0},
    "Male": {"low": 27.0, "high": 37.0},
}

XRAY_TEXT = {
    "normal": (
        "The X-ray screening did not indicate signs of reduced bone density."
    ),
    "osteopenia": (
        "The X-ray screening suggests reduced bone density, consistent with "
        "osteopenia."
    ),
    "osteoporosis": (
        "The X-ray screening indicates elevated osteoporosis risk."
    ),
}


def _grip_score(grip_kg, sex):
    thresholds = GRIP_THRESHOLDS.get(sex, GRIP_THRESHOLDS["Female"])
    if grip_kg is None:
        return 1  # unknown grip strength -> treat as a slight concern
    if grip_kg < thresholds["low"]:
        return 2
    if grip_kg < thresholds["high"]:
        return 1
    return 0


def _grip_text(grip_kg, sex):
    thresholds = GRIP_THRESHOLDS.get(sex, GRIP_THRESHOLDS["Female"])
    if grip_kg is None:
        return "Grip strength was not available for this screening."
    if grip_kg < thresholds["low"]:
        return (
            f"Grip strength ({grip_kg:.1f} kg) is on the lower side for the "
            "reported sex, which can accompany reduced musculoskeletal health."
        )
    if grip_kg < thresholds["high"]:
        return (
            f"Grip strength ({grip_kg:.1f} kg) is within a moderate range."
        )
    return (
        f"Grip strength ({grip_kg:.1f} kg) is in a healthier range for the "
        "reported sex."
    )


def fuse_risk(xray_class, confidence, grip_kg, sex):
    """Combine inputs and return (risk_level, explanation_paragraphs).

    risk_level is one of: Low, Moderate, High.
    explanation is a list of short paragraphs for display.
    """
    xray_class = (xray_class or "normal").strip().lower()
    xray_score = CLASS_WEIGHT.get(xray_class, 0)
    grip_score = _grip_score(grip_kg, sex)
    total = xray_score + grip_score

    if total >= 3:
        risk_level = "High"
    elif total >= 1:
        risk_level = "Moderate"
    else:
        risk_level = "Low"

    paragraphs = []
    if xray_score == 0 and grip_score == 0:
        paragraphs.append(
            "Both screening inputs are within reassuring ranges."
        )
    else:
        paragraphs.append(XRAY_TEXT.get(xray_class, XRAY_TEXT["normal"]))
        paragraphs.append(_grip_text(grip_kg, sex))
        paragraphs.append(
            f"Combined with the reported sex, this screening indicates "
            f"{risk_level.lower()} overall musculoskeletal risk."
        )

    paragraphs.append(
        "This result is intended for screening support only and does not "
        "constitute a medical diagnosis. A qualified healthcare professional "
        "should review all findings."
    )

    return risk_level, paragraphs
