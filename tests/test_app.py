# SPDX-License-Identifier: AGPL-3.0-or-later
"""Ausschließlich zur Laufzeit generierte Testbilder und erfundene Datensätze."""

import io
import json
import tarfile
from contextlib import closing

import pytest
from PIL import Image

from app import store as s
from app.cli import backup
from app.web import SOURCES, create_app

AUTH = {"X-Numismatik": "1"}
BASE = "/api/serien"


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.delenv("TRUSTED_PROXY", raising=False)
    monkeypatch.delenv("PUBLIC_ORIGIN", raising=False)
    app = create_app(tmp_path / "test.sqlite3")
    app.testing = True
    return app.test_client()


def img(color="red", fmt="JPEG"):
    f = io.BytesIO()
    Image.new("RGB", (140, 200), color).save(f, fmt)
    f.seek(0)
    return (f, "bild." + fmt.lower())


def upload(client, **extra):
    fields = {
        "album": "TEST",
        "name": "Muster",
        "blatt": "1",
        "art": "Tablett",
        "modus": "wenden",
        "vorn": img(),
        "hinten": img("blue"),
        "anzahl": "1",
    }
    fields.update(extra)
    return client.post(BASE, data=fields, headers=AUTH)


def result(uid):
    return {
        "serie": uid,
        "ausgaben": {"DEMO": {"name": "Mustermünze"}},
        "muenzen": [
            {
                "reihe": 1,
                "fach": 1,
                "typ": "DEMO",
                "vorn": [60, 50, 45, 0],
                "hinten": [63, 51, 46, 90],
            }
        ],
    }


def test_controls_and_backup(client, tmp_path):
    r = upload(client)
    assert r.status_code == 201
    uid = r.json["serie"]["id"]
    assert upload(client, blatt="2").status_code == 409
    assert len(client.get(BASE).json["serien"]) == 1
    base = f"{BASE}/{uid}/"
    with tarfile.open(fileobj=io.BytesIO(client.get(base + "export").data)) as tar:
        manifest = json.load(tar.extractfile("serie.json"))
        assert manifest["id"] == uid
        assert (
            tar.extractfile(manifest["fotos"][0]["original"]).read() == img()[0].read()
        )
    doc = result(uid)
    assert client.post(base + "pruefen", json=doc, headers=AUTH).json["anzahl"] == 1
    assert not client.get("/api/bestand").json["ausgaben"]
    endpoint = base + "uebernehmen"
    assert client.post(endpoint, json=doc, headers=AUTH).status_code == 200
    assert client.post(endpoint, json=doc, headers=AUTH).status_code == 409
    state = client.get("/api/bestand").json
    coin = state["muenzen"][0]
    assert len(state["muenzen"]) == 1 and coin["jahr"] is None
    for p in state["fotos"].values():
        assert client.get(p["vorschau"]).mimetype == "image/jpeg"
        assert client.get(p["url"]).mimetype == "image/jpeg"
    url = "/api/muenzen/" + coin["id"]
    fields = {"version": 1, "frage": "Prüffrage", "ausgewaehlt": True}
    assert client.patch(url, json=fields).status_code == 403
    assert (
        client.patch(
            url, json=fields, headers={**AUTH, "Origin": "https://example.org"}
        ).status_code
        == 403
    )
    assert (
        client.patch(url, json={**fields, "wertMin": 1}, headers=AUTH).status_code
        == 400
    )
    assert client.patch(url, json=fields, headers=AUTH).json["muenze"]["version"] == 2
    assert client.patch(url, json=fields, headers=AUTH).status_code == 409
    with closing(s.connect(tmp_path / "test.sqlite3")) as db:
        assert db.execute("SELECT count(*) FROM changes").fetchone()[0] == 1
        backup(db, tmp_path / "backup.sqlite3")
    copy = create_app(tmp_path / "backup.sqlite3").test_client()
    assert copy.get("/api/bestand").json["muenzen"][0]["frage"] == "Prüffrage"


def test_invalid_or_duplicate(client):
    assert upload(client, vorn=(io.BytesIO(b"invalid"), "bad.jpeg")).status_code == 400
    assert upload(client, hinten=img()).status_code == 409
    assert not client.get(BASE).json["alben"]
    uid = upload(client, anzahl="2").json["serie"]["id"]
    dest = f"{BASE}/{uid}/uebernehmen"
    doc = result(uid)
    assert client.post(dest, json=doc, headers=AUTH).status_code == 400
    doc["muenzen"] *= 2
    assert client.post(dest, json=doc, headers=AUTH).status_code == 400
    assert not client.get("/api/bestand").json["muenzen"]
    doc["muenzen"] = [
        dict(c, lage=l) for c, l in zip(doc["muenzen"], ["oben", "unten"], strict=True)
    ]
    assert client.post(dest, json=doc, headers=AUTH).json["anzahl"] == 2


def test_heic_and_single(client):
    uid = upload(client, vorn=img(fmt="HEIF"), hinten=None, modus="einseitig").json[
        "serie"
    ]["id"]
    doc = result(uid)
    doc["muenzen"][0].pop("hinten")
    assert (
        client.post(f"{BASE}/{uid}/uebernehmen", json=doc, headers=AUTH).status_code
        == 200
    )
    assert client.get("/api/bestand").json["muenzen"][0]["fotoHinten"] is None


def test_proxy_boundary(monkeypatch, tmp_path):
    monkeypatch.setenv("TRUSTED_PROXY", "192.0.2.3")
    monkeypatch.setenv("PUBLIC_ORIGIN", "https://catalog.example.org")
    c = create_app(tmp_path / "test.sqlite3").test_client()
    for path in ("/", "/api/bestand", "/aufnahme", "/quelle.tar.gz"):
        assert (
            c.get(
                path,
                headers={"Host": "catalog.example.org", "X-Forwarded-For": "192.0.2.3"},
            ).status_code
            == 403
        )
        assert (
            c.get(
                path,
                base_url="https://catalog.example.org",
                environ_base={"REMOTE_ADDR": "192.0.2.3"},
            ).status_code
            == 200
        )
    assert c.get("/health").status_code == 200


def test_source_isolation(client, monkeypatch, tmp_path):
    monkeypatch.setenv("ARCHIVE_DIR", str(s.ROOT / "data"))
    with pytest.raises(s.Problem):
        s.db_path()
    link = tmp_path / "link"
    link.symlink_to(s.ROOT, target_is_directory=True)
    with pytest.raises(s.Problem):
        s.external(link / "example")
    assert client.get("/.git/config").status_code == 404
    assert client.get("/archiv.sqlite3").status_code == 404
    upload(client)
    with tarfile.open(fileobj=io.BytesIO(client.get("/quelle.tar.gz").data)) as tar:
        assert set(tar.getnames()) == {"numismatik/" + f for f in SOURCES}
        assert all(m.isfile() for m in tar.getmembers())
        for name in SOURCES:
            if name not in {"LICENSE", "uv.lock"}:
                assert "SPDX-License-Identifier: AGPL-3.0-or-later" in tar.extractfile(
                    "numismatik/" + name
                ).read(150).decode("utf8", "ignore")
