"""MEDHA — SQLite storage for screening records."""

import os
import sqlite3

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "records.db")


def get_connection():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    """Create the screening records table if it does not exist yet."""
    conn = get_connection()
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS screening_records (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp   TEXT NOT NULL,
            patient_id  TEXT NOT NULL,
            sex         TEXT NOT NULL,
            xray_class  TEXT NOT NULL,
            confidence  REAL NOT NULL,
            grip_kg     REAL NOT NULL,
            risk_level  TEXT NOT NULL,
            explanation TEXT NOT NULL,
            xray_image  TEXT
        )
        """
    )
    conn.commit()
    conn.close()
    _migrate_db()


def _migrate_db():
    """Add newer columns to existing databases (safe to run repeatedly)."""
    conn = get_connection()
    cols = {row["name"] for row in conn.execute("PRAGMA table_info(screening_records)")}
    additions = {
        "height_cm": "REAL",
        "weight_kg": "REAL",
        "bmi": "REAL",
        "grip_source": "TEXT",
        "vision_band": "TEXT",
        "vision_sppb": "TEXT",
    }
    for name, col_type in additions.items():
        if name not in cols:
            conn.execute(
                f"ALTER TABLE screening_records ADD COLUMN {name} {col_type}"
            )
    conn.commit()
    conn.close()


def insert_record(patient_id, sex, xray_class, confidence, grip_kg,
                  risk_level, explanation, xray_image=None,
                  height_cm=None, weight_kg=None, bmi=None,
                  grip_source=None, vision_band=None, vision_sppb=None):
    conn = get_connection()
    cursor = conn.execute(
        """
        INSERT INTO screening_records
            (timestamp, patient_id, sex, xray_class, confidence, grip_kg,
             risk_level, explanation, xray_image,
             height_cm, weight_kg, bmi, grip_source, vision_band, vision_sppb)
        VALUES (datetime('now', 'localtime'), ?, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?)
        """,
        (patient_id, sex, xray_class, confidence, grip_kg,
         risk_level, explanation, xray_image,
         height_cm, weight_kg, bmi, grip_source, vision_band, vision_sppb),
    )
    conn.commit()
    record_id = cursor.lastrowid
    conn.close()
    return record_id


def latest_records(limit=20):
    conn = get_connection()
    rows = conn.execute(
        "SELECT * FROM screening_records ORDER BY id DESC LIMIT ?", (limit,)
    ).fetchall()
    conn.close()
    return [dict(row) for row in rows]


# ------------------------------------------------------------------
# MedhaVision summary (latest functional-mobility screening result)
# ------------------------------------------------------------------

def init_vision_table():
    """Create the vision summary table if it does not exist yet."""
    conn = get_connection()
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS vision_summary (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
            sppb_total    INTEGER,
            sppb_chair    INTEGER,
            sppb_gait     INTEGER,
            sppb_balance  INTEGER,
            risk_100      INTEGER,
            band          TEXT,
            incomplete    TEXT,
            detail        TEXT
        )
        """
    )
    conn.commit()
    conn.close()


def save_vision_summary(sppb_total, sppb_chair, sppb_gait, sppb_balance,
                        risk_100, band, incomplete=None, detail=None):
    """Store the latest vision assessment; keep only the 5 most recent."""
    import json
    init_vision_table()
    conn = get_connection()
    conn.execute(
        """
        INSERT INTO vision_summary
            (sppb_total, sppb_chair, sppb_gait, sppb_balance,
             risk_100, band, incomplete, detail)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (sppb_total, sppb_chair, sppb_gait, sppb_balance,
         risk_100, band, incomplete,
         json.dumps(detail) if detail else None),
    )
    conn.execute(
        """
        DELETE FROM vision_summary WHERE id NOT IN (
            SELECT id FROM vision_summary ORDER BY id DESC LIMIT 5
        )
        """
    )
    conn.commit()
    conn.close()


def latest_vision_summary():
    """Return the most recent vision summary as a dict, or None."""
    init_vision_table()
    conn = get_connection()
    row = conn.execute(
        "SELECT * FROM vision_summary ORDER BY id DESC LIMIT 1"
    ).fetchone()
    conn.close()
    if not row:
        return None
    d = dict(row)
    if d.get("detail"):
        try:
            import json
            d["detail"] = json.loads(d["detail"])
        except (ValueError, TypeError):
            d["detail"] = None
    return d
