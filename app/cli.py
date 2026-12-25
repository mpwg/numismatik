# SPDX-License-Identifier: AGPL-3.0-or-later
"""Administration ohne Webzugang, auch per docker exec -i."""

import argparse
import io
import json
import os
import sqlite3
import sys
import tarfile
from contextlib import closing
from pathlib import Path

from . import store as s


def migrate(conn, filename):
    index = Path(filename).resolve()
    data = json.loads(index.read_text())
    album = data["album"]
    entries = data["muenzen"]
    s.check(
        not conn.execute("SELECT 1 FROM containers").fetchone(),
        "Erstimport nur in einen leeren Bestand.",
        409,
    )
    s.add_types(conn, data["ausgaben"])

    def load(f):
        src = (index.parent / f["pfad"]).resolve()
        s.check(
            src.is_relative_to(index.parent) and src.stat().st_size <= s.MAX_IMAGE,
            "Ungültiger Bildpfad.",
        )
        pic = s.picture(src.read_bytes(), f.get("quelldatei", ""))
        s.check(
            (pic["digest"], pic["width"], pic["height"])
            == (f["sha256"], f["breite"], f["hoehe"]),
            "Bild stimmt nicht mit der Fotoliste überein.",
        )
        return pic

    for sheet in sorted({c["blatt"] for c in entries}):
        section = [c for c in entries if c["blatt"] == sheet]
        for c in section:
            s.check(
                c["album"] == album["id"]
                and c["fotoVorn"] == f"{sheet}v"
                and c["fotoHinten"] == f"{sheet}r",
                "Unklare Fotozuordnung.",
            )
        info = {
            "album": album["id"],
            "name": album["name"],
            "art": "Album",
            "blatt": sheet,
            "modus": "umblättern",
            "anzahl": len(section),
        }
        uid = s.new_batch(
            conn,
            info,
            {
                side: [load(data["fotos"][str(sheet) + role])]
                for side, role in [("vorn", "v"), ("hinten", "r")]
            },
        )
        s.add_coins(
            conn, uid, [dict(c, land=album["land"]) for c in section], initial=True
        )
    if "einband" in data["fotos"]:
        s.save_pic(conn, album["id"], None, "einband", load(data["fotos"]["einband"]))
    conn.execute(
        "UPDATE containers SET updated=?, country=? WHERE id=?",
        (album["stand"], album["land"], album["id"]),
    )
    imported = {c["id"]: c for c in s.coins(conn)}
    for c in entries:
        s.check(
            all(
                imported[c["id"]][k] == v
                for k, v in c.items()
                if k not in ("fotoVorn", "fotoHinten")
            ),
            "Abweichung bei der Übernahme.",
        )
    return {"anzahl": len(imported)}


def put(tar, name, raw):
    f = tarfile.TarInfo(name)
    f.size = len(raw)
    f.mode = 0o600
    tar.addfile(f, io.BytesIO(raw))


def bundle(conn, uid, output):
    batch = s.one_batch(conn, uid)
    with tarfile.open(fileobj=output, mode="w|gz", compresslevel=1) as tar:
        for i, p in enumerate(batch["fotos"]):
            row = conn.execute(
                "SELECT p.digest,p.extension,f.original,f.jpeg FROM pictures p JOIN files f ON p.id=f.id WHERE p.id=?",
                (p["id"],),
            ).fetchone()
            stem = f"{i + 1}-{p['seite']}"
            p.update(
                original=stem + "-original." + row["extension"],
                ansicht=stem + ".jpg",
                sha256=row["digest"],
            )
            put(tar, p["original"], row["original"])
            put(tar, p["ansicht"], row["jpeg"])
        put(tar, "serie.json", s.encode(batch).encode())
        put(
            tar,
            "ergebnis.json",
            s.encode({"serie": uid, "ausgaben": {}, "muenzen": []}).encode(),
        )


def backup(conn, file):
    path = Path(file)
    with path.open("xb"):
        pass
    with closing(sqlite3.connect(path)) as target:
        conn.backup(target)
        s.check(
            target.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
            and not target.execute("PRAGMA foreign_key_check").fetchall(),
            "Backup ungültig.",
        )


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "action",
        choices=[
            "init",
            "migrate",
            "status",
            "list",
            "export",
            "preview",
            "accept",
            "backup",
            "dump",
        ],
    )
    parser.add_argument("file", nargs="?")
    args = parser.parse_args()
    action, file = args.action, args.file
    if action in ("migrate", "export", "preview", "accept", "backup") and not file:
        parser.error("Datei oder Serienkennung fehlt.")
    path = s.db_path()
    if action not in ("init", "migrate"):
        s.check(path.is_file(), "Datenbank fehlt.")
    s.init(path)
    with closing(s.connect(path)) as db:
        if action == "backup":
            backup(db, file)
            return
        with s.transaction(
            db,
            write=action in ("migrate", "accept", "preview"),
            preview=action == "preview",
        ):
            if action == "migrate":
                result = migrate(db, file)
            elif action in ("preview", "accept"):
                data = (
                    json.load(sys.stdin)
                    if file == "-"
                    else json.loads(Path(file).read_text())
                )
                result = s.apply_batch(db, s.key(data["serie"]), data)
            elif action == "export":
                bundle(db, file, sys.stdout.buffer)
                return
            elif action == "list":
                result = s.batches(db)
            elif action == "dump":
                result = s.collection(db)
            else:
                result = {
                    "muenzen": db.execute("SELECT count(*) FROM coins").fetchone()[0],
                    "bilder": db.execute("SELECT count(*) FROM files").fetchone()[0],
                    "offen": db.execute(
                        "SELECT count(*) FROM batches WHERE finished IS NULL"
                    ).fetchone()[0],
                    "integritaet": db.execute("PRAGMA integrity_check").fetchone()[0],
                    "verweise": len(db.execute("PRAGMA foreign_key_check").fetchall()),
                }
        print(s.encode(result))


if __name__ == "__main__":
    try:
        main()
    except (s.Problem, ValueError, KeyError, sqlite3.Error, OSError) as exc:
        sys.exit(f"Fehler: {exc}")
