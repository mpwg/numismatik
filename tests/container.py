# SPDX-License-Identifier: AGPL-3.0-or-later
"""Nur für den isolierten Testcontainer im Workflow mit frischem Volume."""

import json
import struct
import subprocess
import sys
import zlib


def fetch(path, *args, data=None):
    return subprocess.run(
        ["docker", "exec", "-i", "test-archive", "curl", "-fsS",
         "-H", "X-Numismatik: 1", *args, "http://127.0.0.1:8080" + path],
        input=data, capture_output=True, check=True,
    ).stdout


def api(path, body=None):
    args = [] if body is None else ["--json", json.dumps(body)]
    return json.loads(fetch("/api/v1/" + path, *args))


def sample():
    def chunk(name, body):
        return struct.pack(">I", len(body)) + name + body + struct.pack(">I", zlib.crc32(name + body))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", 64, 64, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress((b"\x00" + b"\x32\x65\x87" * 64) * 64))
        + chunk(b"IEND", b"")
    )


def create():
    assert not api("bestand")["muenzen"]
    upload = fetch("/api/v1/aufnahmen", "-F", "modus=einseitig", "-F", "anzahl=1",
                   "-F", "album=TEST", "-F", "name=Muster", "-F", "art=Album",
                   "-F", "blatt=1", "-F", "vorn=@-;filename=test.png", data=sample())
    series = json.loads(upload)["serie"]["id"]
    path = f"aufnahmen/{series}/"
    result = {"serie": series, "ausgaben": {"TEST": {"name": "Mustermünze"}},
              "muenzen": [{"reihe": 1, "fach": 1, "typ": "TEST", "vorn": [32, 32, 40, 0]}]}
    draft = api(path + "entwurf", {"serie": series, "version": 0, "ergebnis": result})
    preview = api(path + "pruefen", draft)
    assert not api("bestand")["muenzen"]
    receipt = api(path + "uebernehmen", dict(draft, vorschau=preview["vorschau"]))
    assert receipt["nummern"] == ["M0001"]
    checklist = api("checklisten", {"name": "Kontrolle", "muenzen": ["M0001"]})
    return {"receipt": receipt, "list": api("checklisten/" + checklist["id"])}


def verify(snapshot, restored):
    receipt = snapshot["receipt"]
    checklist = snapshot["list"]
    assert api("checklisten/" + checklist["id"]) == checklist
    assert checklist["eintraege"][0]["muenze"] == "M0001"
    status = api("verwaltung/integritaet")
    assert status["integritaet"] == "ok" and status["verweise"] == 0
    assert status["muenzen"] == 1 and status["bilder"] == 1 and status["offen"] == 0
    assert api("belege/" + receipt["id"]) == receipt
    coin = api("muenzen/M0001")["muenze"]
    assert coin["id"] == "M0001" and coin["fach"] == 1 and coin["version"] == 1
    assert coin["aufnahmen"][0]["serie"] == receipt["serie"]
    assert coin["aufnahmen"][0]["fotoVorn"] == coin["fotoVorn"]
    assert api("muenzen?q=Musterm%C3%BCnze")["gesamt"] == 1
    assert fetch("/api/v1/fotos/" + coin["fotoVorn"])[4:12] == b"ftypavif"
    assert fetch("/api/v1/vorschau/" + coin["fotoVorn"])[4:12] == b"ftypavif"
    crop = fetch("/api/v1/fotos/" + coin["fotoVorn"] + "/ausschnitt?x=0&y=0&breite=32&hoehe=32")
    assert crop.startswith(b"\xff\xd8") and crop.endswith(b"\xff\xd9")
    if restored:
        # Die Sicherung enthält nur das Archiv. Die JPEGs daraus neu berechnen.
        assert "miniVorn" not in api("katalog")["muenzen"][0]
        subprocess.run(["docker", "exec", "test-archive", "numismatik", "miniaturen"], check=True)
    assert api("katalog")["muenzen"][0]["miniVorn"] is True
    jpeg = fetch("/api/v1/miniaturen/M0001-vorn")
    assert jpeg.startswith(b"\xff\xd8") and jpeg.endswith(b"\xff\xd9")
    for path in ["muenzen/M0001", "bereiche/" + coin["bereich"],
                 "belege/" + receipt["id"], "aufnahmen/" + receipt["serie"]]:
        assert b"<html" in fetch("/" + path)


if __name__ == "__main__":
    if sys.argv[1:] == ["create"]:
        print(json.dumps(create()))
    else:
        verify(json.load(sys.stdin), restored=sys.argv[1:] == ["restore"])
