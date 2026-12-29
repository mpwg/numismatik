# SPDX-License-Identifier: AGPL-3.0-or-later
"""Vertragstests mit echten Antworten des lokalen, synthetischen Testarchivs."""

from jsonschema import Draft202012Validator
from playwright.sync_api import sync_playwright

from browser import API, archive, seed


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

    draft = {"serie": series, "version": 0, "ergebnis": {"serie": series, "muenzen": [{"bestand": None}]}}
    validate(schemas["EntwurfSpeichern"], draft, "Entwurf")
    draft["ergebnis"]["muenzen"][0]["unbekannt"] = True
    validate(schemas["EntwurfSpeichern"], draft, "Entwurf", expected=False)


if __name__ == "__main__":
    with archive() as origin, sync_playwright() as pw:
        client = pw.request.new_context(base_url=origin)
        try:
            verify(client)
        finally:
            client.dispose()
