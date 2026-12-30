# SPDX-License-Identifier: AGPL-3.0-or-later
"""Vertragstests mit echten Antworten des lokalen, synthetischen Testarchivs."""

import json
import struct
import zlib

from jsonschema import Draft202012Validator
from playwright.sync_api import sync_playwright

from browser import API, HEADERS, SAMPLE, archive, seed


def verify(api):
    series, checklist, coin = seed(api)
    spec = api.get(API + "/openapi.json", fail_on_status_code=True).json()
    schemas = spec["components"]["schemas"]
    for schema in schemas.values():
        Draft202012Validator.check_schema(schema)

    def validate(schema, example, path, expected=True):
        validator = Draft202012Validator(dict(schema, components=spec["components"]))
        error = next(validator.iter_errors(example), None)
        if expected and error:
            raise AssertionError(f"{path} {error.json_path} {error.message}")
        if not expected and not error:
            raise AssertionError(f"{path} akzeptiert eine ungültige Eingabe")

    for path, key in [
        ("/start", ""), ("/startbilder", ""),
        ("/sitzung", ""), ("/bestand", ""), ("/katalog", ""),
        ("/muenzen", ""), ("/muenzen/{id}", coin["id"]),
        ("/muenzen/{id}/zusatzfotos", coin["id"]),
        ("/muenzen/{id}/ansicht", coin["id"]), ("/muenzen/{id}/bewertung", coin["id"]),
        ("/aufbewahrung", ""), ("/aufbewahrung/{id}/ansicht", coin["album"]),
        ("/bereiche/{id}/ansicht", coin["bereich"]), ("/fotos/{id}/ansicht", coin["fotoVorn"]),
        ("/checklisten", ""), ("/checklisten/{id}", checklist),
        ("/aufnahmen", ""), ("/aufnahmen/{id}", series),
        ("/aufnahmen/{id}/entwurf", series), ("/belege", ""),
        ("/verwaltung/integritaet", ""), ("/serien", ""), ("/begutachtung", ""),
    ]:
        operation = spec["paths"][API + path]["get"]
        schema = operation["responses"]["200"]["content"]["application/json"]["schema"]
        response = api.get(API + path.format(id=key), fail_on_status_code=True)
        validate(schema, response.json(), path)

    path = API + "/export.ods"
    op = spec["paths"][path]["post"]
    assert op["x-required-role"] == "lesen"
    piece = {key: coin[key] for key in ("id", "version")}
    body = {"muenzen": [piece], "hoch": False}
    validate(schemas["OdsAuswahl"], body, path)
    assert api.post(path, headers=HEADERS, data=dict(body, muenzen=[])).status == 400
    assert api.post(path, headers=HEADERS, data=dict(body, muenzen=[piece, piece])).status == 400
    assert api.post(path, headers=HEADERS, data=dict(body, muenzen=[dict(piece, version=999)])).status == 409
    exported = api.post(path, headers=HEADERS, data=body)
    assert exported.status == 200 and exported.body().startswith(b"PK")
    assert exported.headers["content-type"] in op["responses"]["200"]["content"]
    assert "attachment" in exported.headers["content-disposition"]

    draft = {"serie": series, "version": 0, "ergebnis": {"serie": series, "muenzen": [{"bestand": None}]}}
    validate(schemas["EntwurfSpeichern"], draft, "Entwurf")
    draft["ergebnis"]["muenzen"][0]["unbekannt"] = True
    validate(schemas["EntwurfSpeichern"], draft, "Entwurf", expected=False)

    def photo(color):
        # Die RGB-Werte ergeben unterschiedliche, gültige PNGs für die Dublettenprüfung.
        original = SAMPLE()
        body = zlib.compress((b"\x00" + bytes(color) * 64) * 64)
        crc = zlib.crc32(b"IDAT" + body)
        data = original[:33] + struct.pack(">I", len(body)) + b"IDAT" + body + struct.pack(">I", crc) + original[-12:]
        return {"name": "probe.png", "mimeType": "image/png", "buffer": data}

    url = API + "/muenzen/" + coin["id"]
    extra = url + "/zusatzfotos"
    upload = {"version": str(coin["version"]), "hinten": photo([11, 22, 33]),
              "auftraege": json.dumps(["Jahrgang", "Erhaltung"])}
    example = {"version": coin["version"], "hinten": "probe.png", "auftraege": upload["auftraege"]}
    validate(schemas["Fotoupload"], example, "Rückseite")
    validate(schemas["Fotoupload"], dict(example, vorn="vorn.png"), "Fotopaar")
    validate(schemas["Fotoupload"], dict(example, rand="rand.png"), "Rückseite und Rand", expected=False)
    assert api.post(extra, headers=HEADERS, multipart=dict(upload, rand=photo([12, 22, 33]))).status == 400
    assert api.get(extra).json()["fotos"] == []
    saved = api.post(extra, headers=HEADERS, multipart=upload, fail_on_status_code=True).json()
    validate(schemas["Zusatzfotos"], saved, "Zusatzfoto")
    assert api.post(extra, headers=HEADERS, multipart=upload).status == 409
    entry = saved["fotos"][0]
    assert entry["art"] == "hinten" and entry["offen"]
    assert api.get(API + "/vorschau/" + entry["bilder"][0]).ok
    current = api.get(url).json()
    validate(schemas["Exemplar"], current, "Münze mit Vormerkung")
    assert current["muenze"] == dict(coin, neueFotos=1, fotoAuftraege=["Jahrgang", "Erhaltung"],
                                     version=coin["version"] + 1)
    pending = API + "/muenzen?pruefliste=1&grund=fotos"
    assert api.get(pending).json()["gesamt"] == 1
    assert api.get(API + "/muenzen?grund=fehler").status == 400
    mark = {"offen": False, "version": saved["version"], "auftraege": []}
    validate(schemas["Fotopruefung"], mark, "Prüfstatus ändern")
    closed = api.patch(extra + "/" + entry["id"], headers=HEADERS, fail_on_status_code=True, data=mark).json()
    validate(schemas["Zusatzfotos"], closed, "Prüfung abschließen")
    assert not closed["fotos"][0]["offen"]
    assert api.get(pending).json()["gesamt"] == 0
    saved = api.post(extra, headers=HEADERS, fail_on_status_code=True, multipart={
        "version": str(closed["version"]), "vorn": photo([44, 55, 66]), "hinten": photo([77, 88, 99])
    }).json()
    front, back = saved["fotos"][0]["bilder"]
    pair = {"version": saved["version"], "fotoVorn": front, "fotoHinten": back}
    validate(schemas["Hauptbilder"], pair, "Hauptbildpaar")
    assert api.post(url + "/hauptbilder", headers=HEADERS, data=dict(pair, fotoHinten=entry["id"])).status == 400
    selected = api.post(url + "/hauptbilder", headers=HEADERS, data=pair, fail_on_status_code=True).json()
    validate(schemas["Zusatzfotos"], selected, "Hauptbilder wählen")
    full = api.get(API + "/bestand", fail_on_status_code=True).json()
    assert "zusatzfotos" not in full
    validate(schemas["Bestand"], full, "Bestand mit Zusatzaufnahmen")
    assert "zusatzfotos" not in api.get(API + "/katalog").json()
    view = api.get(url + "/ansicht", fail_on_status_code=True).json()
    validate(schemas["Einzelansicht"], view, "Münze mit Zusatzpaar")
    assert view["muenzen"][0]["fotoVorn"] == front and view["muenzen"][0]["fotoHinten"] == back
    assert view["muenzen"][0]["aufnahmen"] == coin["aufnahmen"]
    assert api.get(API + "/verwaltung/integritaet").json()["integritaet"] == "ok"


if __name__ == "__main__":
    with archive() as origin, sync_playwright() as pw:
        client = pw.request.new_context(base_url=origin)
        try:
            verify(client)
        finally:
            client.dispose()
