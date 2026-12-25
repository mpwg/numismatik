# SPDX-License-Identifier: AGPL-3.0-or-later
"""Ein gemeinsamer Bestand hinter einem authentifizierenden Reverse-Proxy."""

import os
import sqlite3
import tarfile
import tempfile
from pathlib import Path
from threading import BoundedSemaphore
from urllib.parse import urlsplit

from flask import Flask, abort, g, request, send_file
from werkzeug.exceptions import HTTPException

from . import store as s
from .cli import bundle, put

UPLOAD = BoundedSemaphore(1)
ASSETS = (
    "index.html",
    "archiv.css",
    "archiv.js",
    "aufnahme/index.html",
    "aufnahme/aufnahme.css",
    "aufnahme/aufnahme.js",
)
SOURCES = (
    "LICENSE",
    "AGENTS.md",
    "README.md",
    "pyproject.toml",
    "uv.lock",
    "Dockerfile",
    "compose.yaml",
    ".dockerignore",
    ".gitignore",
    "app/__init__.py",
    "app/schema.sql",
    "app/store.py",
    "app/cli.py",
    "app/web.py",
    "tests/test_app.py",
    *("public/" + x for x in ASSETS),
)


def archive(name, build):
    stream = tempfile.TemporaryFile()  # noqa: SIM115 - send_file owns the stream
    try:
        build(stream)
        stream.seek(0)
        return send_file(
            stream,
            mimetype="application/gzip",
            download_name=name + ".tar.gz",
            as_attachment=True,
            conditional=False,
        )
    except BaseException:
        stream.close()
        raise


def source_archive(stream):
    with tarfile.open(fileobj=stream, mode="w:gz") as tar:
        for name in SOURCES:
            path = s.ROOT / name
            s.check(path.resolve() == path and path.is_file(), "Quelldatei fehlt.", 503)
            put(tar, "numismatik/" + name, path.read_bytes())


def create_app(path: Path | None = None):
    os.umask(0o077)
    app = Flask(__name__, static_folder=None)
    app.config.update(
        MAX_CONTENT_LENGTH=120 * 1024**2,
        MAX_FORM_PARTS=20,
        MAX_FORM_MEMORY_SIZE=512 * 1024,
    )
    app.json.ensure_ascii = False
    path = path or s.db_path()
    s.init(path)
    proxy = os.getenv("TRUSTED_PROXY")
    origin = os.getenv("PUBLIC_ORIGIN", "").rstrip("/")
    if proxy and not origin.startswith("https://"):
        raise RuntimeError("HTTPS-Ursprung für den Reverse-Proxy fehlt.")

    def db():
        if "db" not in g:
            g.db = s.connect(path)
        return g.db

    @app.teardown_appcontext
    def close_db(_err):
        if "db" in g:
            g.db.close()

    @app.before_request
    def access():
        # Die TCP-Quelle kommt vom Webserver. X-Forwarded-For ist kein Identitätsnachweis.
        if request.path == "/health" and request.remote_addr in ("127.0.0.1", "::1"):
            return
        if proxy:
            if request.remote_addr != proxy or request.host != urlsplit(origin).netloc:
                abort(403)
        elif origin:
            if request.host != urlsplit(origin).netloc:
                abort(403)
        elif request.host.split(":")[0] not in ("localhost", "127.0.0.1"):
            abort(403)
        if request.method not in ("GET", "HEAD"):
            expected = origin or request.host_url.rstrip("/")
            if (
                request.headers.get("X-Numismatik") != "1"
                or request.headers.get("Origin", expected) != expected
                or request.headers.get("Sec-Fetch-Site") == "cross-site"
            ):
                abort(403)
            if request.path != "/api/serien":
                request.max_content_length = 4 * 1024**2

    @app.after_request
    def headers(response):
        response.headers.update(
            {
                "Cache-Control": "private, no-store",
                "X-Content-Type-Options": "nosniff",
                "X-Frame-Options": "DENY",
                "Referrer-Policy": "no-referrer",
                "Content-Security-Policy": "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
            }
        )
        return response

    @app.errorhandler(s.Problem)
    def validation(err):
        return {"error": str(err)}, err.status

    @app.errorhandler(HTTPException)
    def http_error(err):
        return {
            "error": {
                403: "Kein Zugriff.",
                404: "Nicht gefunden.",
                413: "Dateien zu groß. Insgesamt sind 120 MiB zulässig.",
            }.get(err.code, "Anfrage konnte nicht verarbeitet werden.")
        }, err.code

    @app.errorhandler(sqlite3.IntegrityError)
    def conflict(_err):
        return {"error": "Konflikt mit vorhandenem Bestand."}, 409

    @app.get("/health")
    def health():
        db().execute("SELECT 1 FROM batches LIMIT 1")
        return {"ok": True}

    @app.get("/quelle.tar.gz")
    def sources():
        return archive("numismatik", source_archive)

    @app.get("/api/bestand")
    def collection():
        with s.transaction(db(), write=False):
            return s.collection(db())

    @app.patch("/api/muenzen/<ident>")
    def edit(ident):
        changes = request.get_json()
        with s.transaction(db()):
            return {"muenze": s.change(db(), ident, changes)}

    @app.get("/api/fotos/<uid>", defaults={"small": False})
    @app.get("/api/vorschau/<uid>", defaults={"small": True})
    def foto(uid, small):
        query = (
            "SELECT jpeg FROM previews WHERE id=?"
            if small
            else "SELECT jpeg FROM files WHERE id=?"
        )
        row = db().execute(query, (uid,)).fetchone()
        if not row:
            abort(404)
        return app.response_class(row[0], mimetype="image/jpeg")

    @app.get("/api/serien")
    def list_series():
        with s.transaction(db(), write=False):
            return {"serien": s.batches(db()), "alben": list(s.boxes(db()).values())}

    @app.post("/api/serien")
    def upload():
        with UPLOAD:
            fields = request.form.to_dict()
            for field in ("album", "name", "art", "blatt", "modus"):
                s.check(field in fields, "Bitte alle Pflichtfelder ausfüllen.")
            for field in ("blatt", "anzahl"):
                val = fields.get(field, "")
                s.check(
                    (field == "anzahl" and not val)
                    or (val.isdecimal() and len(val) <= 5),
                    "Ungültige Zahl.",
                )
                fields[field] = int(val) if val else None
            s.check(
                set(request.files) <= {"vorn", "hinten", "detail"},
                "Unbekannte Bildseite.",
            )
            pictures = {}
            for role, files in request.files.lists():
                s.check(
                    len(files) <= (4 if role == "detail" else 1), "Zu viele Bilder."
                )
                pictures[role] = [
                    s.picture(f.read(s.MAX_IMAGE + 1), f.filename) for f in files
                ]
            with s.transaction(db()):
                uid = s.new_batch(db(), fields, pictures)
                return {"serie": s.one_batch(db(), uid)}, 201

    @app.post("/api/serien/<uid>/<action>")
    def import_batch(uid, action):
        if action not in ("pruefen", "uebernehmen"):
            abort(404)
        data = request.get_json()
        with s.transaction(db(), preview=action == "pruefen"):
            return s.apply_batch(db(), uid, data)

    @app.get("/api/serien/<uid>/export")
    def export(uid):
        with s.transaction(db(), write=False):
            return archive("serie-" + uid, lambda stream: bundle(db(), uid, stream))

    @app.get("/", defaults={"asset": "index.html"})
    @app.get("/<path:asset>")
    def static_asset(asset):
        if asset in ("aufnahme", "aufnahme/"):
            asset = "aufnahme/index.html"
        if asset not in ASSETS:
            abort(404)
        return send_file(s.ROOT / "public" / asset)

    return app
