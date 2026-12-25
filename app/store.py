# SPDX-License-Identifier: AGPL-3.0-or-later
"""SQLite-Katalog. Auch die Originale sind Teil des transaktionalen Backups."""

import hashlib
import io
import json
import math
import os
import re
import sqlite3
import uuid
from contextlib import contextmanager
from datetime import date
from pathlib import Path

from PIL import Image, ImageOps
from pillow_heif import register_heif_opener

register_heif_opener(thumbnails=False, decode_threads=1)
Image.MAX_IMAGE_PIXELS = 55_000_000
ROOT = Path(__file__).resolve().parent.parent
KINDS = ("Album", "Schachtel", "Tablett", "Etui", "Sonstiges")
MODES = ("umblättern", "wenden", "einseitig")
RATINGS = ("Keine Besonderheit", "Interessant", "Potenziell wertvoll", "Offen")
EDITABLE = {
    "jahr",
    "jahrStatus",
    "erhaltung",
    "beobachtung",
    "pruefen",
    "praegequalitaet",
    "einschaetzung",
    "praegestaette",
    "frage",
    "ausgewaehlt",
    "wertMin",
    "wertMax",
    "wertQuelle",
    "wertStand",
}
MAX_IMAGE = 30 * 1024**2


class Problem(ValueError):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def check(ok, message, status=400):
    if not ok:
        raise Problem(message, status)


def encode(data):
    return json.dumps(
        data, ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":")
    )


def external(path):
    resolved = Path(path).expanduser().resolve()
    check(
        not resolved.is_relative_to(ROOT),
        "Private Daten müssen außerhalb des Quellordners liegen.",
    )
    return resolved


def db_path():
    root = external(os.getenv("ARCHIVE_DIR", Path.home() / "Numismatik-Privat"))
    check(
        not ROOT.is_relative_to(root),
        "Datenverzeichnis darf das Projekt nicht umschließen.",
    )
    return external(root / "archiv.sqlite3")


def connect(path):
    conn = sqlite3.connect(path, timeout=20, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA trusted_schema=OFF")
    return conn


def init(path):
    path = external(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    conn = connect(path)
    try:
        version = conn.execute("PRAGMA user_version").fetchone()[0]
        check(version in (0, 1, 2), "Datenbankschema wird nicht unterstützt.")
        conn.execute("PRAGMA journal_mode=WAL")
        if version < 2:
            conn.executescript((ROOT / "app/schema.sql").read_text())
        # Auch eine unterbrochene Aktualisierung kann fortgesetzt werden.
        missing = conn.execute(
            "SELECT id FROM pictures EXCEPT SELECT id FROM previews"
        ).fetchall()
        for row in missing:
            data = conn.execute(
                "SELECT jpeg FROM files WHERE id=?", (row[0],)
            ).fetchone()[0]
            conn.execute(
                "INSERT OR IGNORE INTO previews VALUES(?,?)", (row[0], preview(data))
            )
    finally:
        conn.close()


@contextmanager
def transaction(conn, *, write=True, preview=False):
    conn.execute("BEGIN IMMEDIATE" if write else "BEGIN")
    try:
        yield
        if not preview:
            conn.commit()
    finally:
        if conn.in_transaction:
            conn.rollback()


def string(value, label, limit=2000, required=False):
    check(
        isinstance(value, str)
        and len(value) <= limit
        and "\0" not in value
        and (not required or value.strip()),
        "Ungültiges Feld „" + label + "“.",
    )
    return value.strip()


def key(value):
    check(
        isinstance(value, str)
        and re.fullmatch("[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}", value)
        and value not in ("constructor", "prototype"),
        "Ungültige Kennung.",
    )
    return value


def integer(value, maximum=99999):
    check(
        type(value) is int and 1 <= value <= maximum,
        f"Ganze Zahl von 1 bis {maximum} erwartet.",
    )
    return value


def number(value):
    return type(value) in (float, int) and abs(value) < 1e12 and math.isfinite(value)


def preview(data):
    with Image.open(io.BytesIO(data)) as im:
        im.thumbnail((1800, 1800))
        out = io.BytesIO()
        im.save(out, "JPEG", quality=84)
        return out.getvalue()


def picture(raw, filename=""):
    check(0 < len(raw) <= MAX_IMAGE, "Bild fehlt oder überschreitet 30 MiB.", 413)
    try:
        with Image.open(io.BytesIO(raw), formats=("JPEG", "PNG", "HEIF", "WEBP")) as im:
            check(
                im.width * im.height <= Image.MAX_IMAGE_PIXELS and min(im.size) >= 32,
                "Unzulässige Bildmaße.",
            )
            ext = {
                "MPO": "jpg",
                "JPEG": "jpg",
                "HEIF": "heic",
                "WEBP": "webp",
                "PNG": "png",
            }[im.format]
            # Bildkoordinaten beziehen sich auf das aufrecht angezeigte Bild.
            im = ImageOps.exif_transpose(im)
            out = io.BytesIO()
            im.convert("RGB").save(out, "JPEG", quality=95, subsampling=0)
            return {
                "id": uuid.uuid4().hex,
                "width": im.width,
                "height": im.height,
                "digest": hashlib.sha256(raw).hexdigest(),
                "extension": ext,
                "raw": raw,
                "jpeg": out.getvalue(),
                "preview": preview(out.getvalue()),
                "provenance": Path(filename or "").name[:255],
            }
    except (
        OSError,
        SyntaxError,
        KeyError,
        Image.DecompressionBombError,
        ValueError,
    ) as exc:
        if isinstance(exc, Problem):
            raise
        raise Problem(
            "Bild unlesbar. Bitte JPEG, PNG, WebP oder HEIC verwenden."
        ) from exc


def save_pic(conn, box, batch, side, pic):
    check(
        not conn.execute(
            "SELECT 1 FROM pictures WHERE digest=?", (pic["digest"],)
        ).fetchone(),
        "Dieses Foto ist bereits archiviert.",
        409,
    )
    conn.execute(
        "INSERT INTO pictures VALUES(:id,:box,:batch,:side,:width,:height,:digest,:extension,:provenance)",
        dict(pic, box=box, batch=batch, side=side),
    )
    conn.execute("INSERT INTO files VALUES(:id,:raw,:jpeg)", pic)
    conn.execute("INSERT INTO previews VALUES(:id,:preview)", pic)
    return pic["id"]


def new_batch(conn, info, pictures):
    box = key(info["album"])
    name = string(info["name"], "Name", 120, True)
    check(
        info["art"] in KINDS and info["modus"] in MODES, "Behälter oder Wendeart fehlt."
    )
    sheet = integer(info["blatt"])
    expected = info.get("anzahl")
    if expected is not None:
        integer(expected, 1000)
    note = string(info.get("notiz", ""), "Notiz")
    check(
        "vorn" in pictures
        and (("hinten" in pictures) == (info["modus"] != "einseitig")),
        "Bildseiten und Wendeart passen nicht zusammen.",
    )
    existing = conn.execute("SELECT * FROM containers WHERE id=?", (box,)).fetchone()
    if existing:
        check(
            (existing["id"], existing["name"], existing["kind"])
            == (box, name, info["art"]),
            "Diese Kennung gehört zu einem anderen Behälter. Vorhandenen Behälter wählen.",
            409,
        )
    else:
        conn.execute(
            "INSERT INTO containers(id,name,kind) VALUES(?,?,?)",
            (box, name, info["art"]),
        )
    uid = uuid.uuid4().hex
    check(
        not conn.execute(
            "SELECT 1 FROM batches WHERE box=? AND sheet=?", (box, sheet)
        ).fetchone(),
        "Dieses Blatt ist schon angelegt. Bitte die vorhandene Serie verwenden.",
        409,
    )
    conn.execute(
        "INSERT INTO batches(id,box,sheet,mode,notes,expected) VALUES(?,?,?,?,?,?)",
        (uid, box, sheet, info["modus"], note, expected),
    )
    for role, imgs in pictures.items():
        for img in imgs:
            save_pic(conn, box, uid, role, img)
    return uid


def photo_rows(conn, uid=None):
    query = """SELECT p.id,p.box album,b.sheet blatt, p.batch serie,p.side seite,
                 p.width breite,p.height hoehe FROM pictures p LEFT JOIN batches b ON b.id=p.batch"""
    if uid:
        query += " WHERE p.batch=?"
    return [
        dict(row, url="/api/fotos/" + row["id"], vorschau="/api/vorschau/" + row["id"])
        for row in conn.execute(query, (uid,) if uid else ())
    ]


def batches(conn, uid=None):
    query = """SELECT b.id,b.box album,c.name,c.kind art,b.sheet blatt,b.mode modus,
              b.notes notiz,b.expected anzahl,b.created erstellt,
              CASE WHEN finished IS NULL THEN 'offen' ELSE 'erfasst' END status
              FROM batches b JOIN containers c ON b.box=c.id"""
    if uid:
        query += " WHERE b.id=?"
    rows = {
        r["id"]: dict(r, fotos=[])
        for r in conn.execute(
            query + " ORDER BY (b.finished IS NULL) DESC, b.rowid DESC",
            (uid,) if uid else (),
        )
    }
    for photo in photo_rows(conn, uid):
        if photo["serie"] in rows:
            rows[photo["serie"]]["fotos"].append(photo)
    return list(rows.values())


def boxes(conn):
    return {
        r["id"]: dict(r)
        for r in conn.execute("""SELECT c.id,c.name,c.kind art,c.country land,c.updated stand,p.id einband
        FROM containers c LEFT JOIN pictures p ON c.id=p.box AND p.side='einband' ORDER BY c.id""")
    }


def one_batch(conn, uid):
    result = batches(conn, uid)
    check(result, "Serie nicht gefunden.", 404)
    return result[0]


def validate_details(d):
    check(d["einschaetzung"] in RATINGS, "Unbekannte Einschätzung.")
    if d["jahrStatus"] == "offen":
        check(d["jahr"] is None, "Ein offenes Jahr muss leer bleiben.")
    else:
        check(d["jahrStatus"] in ("vermutet", "abgelesen"), "Ungültiger Jahrstatus.")
        integer(d["jahr"], 3000)
    for k in (
        "erhaltung",
        "beobachtung",
        "pruefen",
        "praegequalitaet",
        "praegestaette",
        "frage",
        "wertQuelle",
        "wertStand",
        "land",
        "paarung",
    ):
        d[k] = string(
            d[k], k, required=k in ("erhaltung", "praegequalitaet", "paarung")
        )
    check(
        type(d["ausgewaehlt"]) is bool and type(d["typSicher"]) is bool,
        "Ungültige Auswahl.",
    )
    lo, hi = d["wertMin"], d["wertMax"]
    if lo is not None or hi is not None:
        check(
            number(lo) and number(hi) and 0 <= lo <= hi,
            "Bitte beide Grenzen der Preisspanne in aufsteigender Reihenfolge angeben.",
        )
        check(d["wertQuelle"] and d["wertStand"], "Quelle und Stand des Werts fehlen.")
    if d["wertStand"]:
        try:
            date.fromisoformat(d["wertStand"])
        except ValueError as exc:
            raise Problem("Ungültiges Datum.") from exc
    return d


def region(values, pic):
    check(
        isinstance(values, list)
        and len(values) == 4
        and all(number(v) for v in values),
        "Je Bild werden [x, y, Durchmesser, Drehwinkel] benötigt.",
    )
    x, y, d, a = values
    check(
        0 <= x < pic["breite"]
        and 0 <= y < pic["hoehe"]
        and 1 <= d <= max(pic["breite"], pic["hoehe"]) * 2
        and abs(a) <= 360,
        "Ausschnitt außerhalb des Bildes.",
    )
    return values


def add_types(conn, definitions):
    check(isinstance(definitions, dict), "Ausgaben fehlen.")
    for code, raw in definitions.items():
        key(code)
        check(isinstance(raw, dict), "Ungültige Ausgabe.")
        t = {
            k: string(raw.get(k, ""), k, required=k == "name")
            for k in (
                "name",
                "motiv",
                "material",
                "masse",
                "durchmesser",
                "rand",
                "grund",
            )
        }
        t.update({k: raw.get(k) for k in ("katalog", "wert")})
        if t["katalog"] is not None:
            integer(t["katalog"], 10**10)
        check(t["wert"] is None or number(t["wert"]), "Nennwert ungültig.")
        t["vergleich"] = raw.get("vergleich", {})
        check(
            isinstance(t["vergleich"], dict)
            and all(
                yr.isdecimal()
                and isinstance(v, str)
                and re.fullmatch(r"\d{1,10}([,.]\d{1,2})?", v)
                for yr, v in t["vergleich"].items()
            ),
            "Ungültiger Richtwert.",
        )
        existing = conn.execute(
            "SELECT details FROM types WHERE id=?", (code,)
        ).fetchone()
        check(
            not existing or existing[0] == encode(t),
            "Bereits vergebene Typkennung mit abweichenden Angaben.",
            409,
        )
        if not existing:
            conn.execute("INSERT INTO types VALUES(?,?)", (code, encode(t)))


def add_coins(conn, uid, items, *, initial=False):
    batch = one_batch(conn, uid)
    check(batch["status"] == "offen", "Diese Serie wurde bereits erfasst.", 409)
    check(
        isinstance(items, list) and 0 < len(items) <= 1000,
        "Eine Serie benötigt 1 bis 1.000 Münzen.",
    )
    check(
        batch["anzahl"] in (None, len(items)),
        "Anzahl und Kontrollzählung stimmen nicht überein.",
    )
    pics = {p["seite"]: p for p in batch["fotos"]}
    front, back = pics["vorn"], pics.get("hinten")
    seen = set()
    for c in items:
        check(isinstance(c, dict), "Eintrag fehlt.")
        check(
            set(c)
            <= EDITABLE
            | {
                "id",
                "album",
                "blatt",
                "reihe",
                "fach",
                "lage",
                "typ",
                "typSicher",
                "land",
                "vorn",
                "hinten",
                "paarung",
                "fotoVorn",
                "fotoHinten",
            },
            "Unbekanntes Münzfeld.",
        )
        check(
            initial
            or not any(
                k in c for k in ("id", "album", "blatt", "fotoVorn", "fotoHinten")
            ),
            "Nummern und Standort werden aus der Serie abgeleitet.",
        )
        code = key(c.get("typ"))
        check(
            conn.execute("SELECT 1 FROM types WHERE id=?", (code,)).fetchone(),
            "Unbekannter Münztyp.",
        )
        row, pocket = integer(c.get("reihe")), integer(c.get("fach"))
        pos = string(c.get("lage", "einzeln"), "Lage", 120, True)
        loc = (row, pocket, pos.casefold())
        check(
            loc not in seen, "Mehrere Münzen auf demselben Platz. Lage im Fach angeben."
        )
        seen.add(loc)
        check(back or c.get("hinten") is None, "Kein Rückseitenfoto verfügbar.")
        details = {
            "jahr": None,
            "jahrStatus": "offen",
            "typSicher": False,
            "land": "",
            "praegestaette": "",
            "praegequalitaet": "offen",
            "erhaltung": "Nicht beurteilbar",
            "beobachtung": "",
            "pruefen": "",
            "einschaetzung": "Offen",
            "ausgewaehlt": False,
            "frage": "",
            "wertMin": None,
            "wertMax": None,
            "wertQuelle": "",
            "wertStand": "",
            "paarung": "nach Lage vermutet" if back else "Gegenansicht fehlt",
        }
        details.update({k: c[k] for k in details if k in c})
        details["vorn"] = region(c.get("vorn"), front)
        details["hinten"] = region(c.get("hinten"), back) if back else None
        validate_details(details)
        n = None
        if initial:
            check(re.fullmatch("M[0-9]+", c["id"]), "Ungültige Bestandsnummer.")
            n = integer(int(c["id"][1:]), 10**10)
        conn.execute(
            """INSERT INTO coins(num,batch,row_no,pocket,position,type_id,front,back,details)
            VALUES(?,?,?,?,?,?,?,?,?)""",
            (
                n,
                uid,
                row,
                pocket,
                pos,
                code,
                front["id"],
                back and back["id"],
                encode(details),
            ),
        )
    check(
        not conn.execute(
            """SELECT 1 FROM coins WHERE batch=? GROUP BY row_no,pocket
        HAVING count(*)>1 AND sum(lower(position)='einzeln')>0""",
            (uid,),
        ).fetchone(),
        "Mehrfachfach mit Einzelplatz. Bitte Lage je Münze angeben.",
    )
    conn.execute(
        "UPDATE batches SET finished=CURRENT_TIMESTAMP,receipt=? WHERE id=?",
        (hashlib.sha256(encode([uid, items]).encode()).hexdigest(), uid),
    )
    conn.execute(
        "UPDATE containers SET updated=date('now') WHERE id=?", (batch["album"],)
    )
    return {
        "anzahl": len(items),
        "plaetze": [
            dict(r)
            for r in conn.execute(
                "SELECT row_no reihe,pocket fach,count(*) anzahl FROM coins WHERE batch=? GROUP BY row_no,pocket",
                (uid,),
            )
        ],
    }


def apply_batch(conn, uid, data):
    check(
        isinstance(data, dict)
        and data.get("serie") == uid
        and set(data) <= {"serie", "ausgaben", "muenzen"},
        "Ergebnis passt nicht zur Serie.",
    )
    add_types(conn, data.get("ausgaben", {}))
    return add_coins(conn, uid, data.get("muenzen"))


def coins(conn, num=None):
    query = """SELECT m.*,b.box,b.sheet FROM coins m JOIN batches b ON m.batch=b.id"""
    if num is not None:
        query += " WHERE m.num=?"
    return [
        dict(
            json.loads(r["details"]),
            id=f"M{r['num']:04d}",
            album=r["box"],
            blatt=r["sheet"],
            reihe=r["row_no"],
            fach=r["pocket"],
            lage=r["position"],
            typ=r["type_id"],
            fotoVorn=r["front"],
            fotoHinten=r["back"],
            version=r["version"],
        )
        for r in conn.execute(
            query + " ORDER BY m.num", (num,) if num is not None else ()
        )
    ]


def collection(conn):
    finished = {
        r[0] for r in conn.execute("SELECT id FROM batches WHERE finished IS NOT NULL")
    }
    return {
        "alben": boxes(conn),
        "muenzen": coins(conn),
        "ausgaben": {
            r["id"]: json.loads(r["details"])
            for r in conn.execute("SELECT * FROM types")
        },
        "fotos": {
            p["id"]: p
            for p in photo_rows(conn)
            if not p["serie"] or p["serie"] in finished
        },
    }


def change(conn, ident, patch):
    check(re.fullmatch("M[0-9]{4,12}", ident), "Nummer ungültig.", 404)
    n = int(ident[1:])
    check(
        isinstance(patch, dict)
        and set(patch) <= (EDITABLE | {"version"})
        and "version" in patch
        and len(patch) > 1,
        "Ungültige Änderung.",
    )
    r = conn.execute("SELECT details, version FROM coins WHERE num=?", (n,)).fetchone()
    check(r, "Münze fehlt.", 404)
    check(
        patch["version"] == r["version"],
        "Zwischenzeitlich geändert. Bitte neu laden.",
        409,
    )
    d = json.loads(r["details"])
    d.update({k: v for k, v in patch.items() if k in EDITABLE})
    validate_details(d)
    if encode(d) != r["details"]:
        conn.execute(
            "INSERT INTO changes(num,version,previous) VALUES(?,?,?)",
            (n, r["version"], r["details"]),
        )
        conn.execute(
            "UPDATE coins SET details=?,version=version+1 WHERE num=?", (encode(d), n)
        )
        conn.execute(
            "UPDATE containers SET updated=date('now') WHERE id=(SELECT b.box FROM batches b JOIN coins c ON c.batch=b.id WHERE c.num=?)",
            (n,),
        )
    return coins(conn, n)[0]
