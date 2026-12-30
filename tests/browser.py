# SPDX-License-Identifier: AGPL-3.0-or-later
"""Playwright gegen den lokalen Release-Build mit einem leeren Archiv je Testlauf."""

import json
import os
import runpy
import socket
import subprocess
import tempfile
import time
import unicodedata
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree
from zipfile import ZIP_STORED, ZipFile

from pypdf import PdfReader
from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
SAMPLE = runpy.run_path(str(ROOT / "tests/container.py"))["sample"]
API = "/api/v1"
COIN = API + "/muenzen/M0001"
HEADERS = {"X-Numismatik": "1"}
COUNT = 33  # Mehr als die ersten 32 Treffer.


@contextmanager
def archive():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        address = sock.getsockname()
    listen = f"{address[0]}:{address[1]}"
    with tempfile.TemporaryDirectory(prefix="numismatik-browser-") as directory:
        env = dict(os.environ, ARCHIVE_DIR=directory, LISTEN=listen)
        env.pop("ARCHIVE_ID", None)
        env.pop("TRUSTED_PROXY", None)
        env.pop("PUBLIC_ORIGIN", None)
        with subprocess.Popen([ROOT / "target/release/numismatik", "serve"], env=env) as server:
            try:
                deadline = time.monotonic() + 15
                while True:
                    if server.poll() is not None:
                        raise RuntimeError("Das Testarchiv konnte nicht starten.")
                    try:
                        with socket.create_connection(address, timeout=1):
                            break
                    except OSError:
                        if time.monotonic() >= deadline:
                            raise
                        time.sleep(0.05)
                yield "http://" + listen
            finally:
                server.terminate()
                try:
                    server.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    server.kill()


def seed(api, *, grid=False, dealer=False):
    def post(path, **kwargs):
        return api.post(API + path, headers=HEADERS, fail_on_status_code=True, **kwargs).json()

    assert not api.get(API + "/bestand").json()["muenzen"]
    upload = post("/aufnahmen", multipart={
        "modus": "einseitig", "anzahl": str(COUNT), "album": "TEST", "name": "Muster",
        "art": "Album", "blatt": "1",
        "vorn": {"name": "test.png", "mimeType": "image/png", "buffer": SAMPLE()},
    })
    series = upload["serie"]["id"]
    path = "/aufnahmen/" + series
    result = {
        "serie": series,
        "ausgaben": {"TEST": {"name": "2 Groschen", "katalog": 745}, "T2": {"name": "Mustermünze"}},
        "muenzen": [
            {"reihe": i // 6 + 1 if grid else 1, "fach": i % 6 + 1 if grid else i + 1,
             "typ": "TEST" if i < 2 else "T2", "typSicher": True,
             "jahr": [1964, 1967][i] if i < 2 else 1955, "jahrStatus": "abgelesen",
             "vorn": [6 + 10 * (i % 6), 6 + 10 * (i // 6), 8, 90 if i == 0 else 0]}
            for i in range(COUNT)
        ],
    }
    if dealer:
        result["ausgaben"] = {"TEST": {
            "name": "10 Schilling", "material": "Silber", "motiv": "Adler",
            "praegeserie": "Musterserie", "vergleich": {"1963": "1,23", "1964": "3,45"}, "masse": "7 g", "durchmesser": "25 mm", "rand": "geriffelt",
        }}
        for item in result["muenzen"]:
            item.update(typ="TEST", land="Österreich", jahr=1963)
        result["muenzen"][-1].update(jahr=None, jahrStatus="offen",
                                     beobachtung="Kerbe am Rand. Privatnotiz", frage="Geheime Frage")
    draft = post(path + "/entwurf", data={"serie": series, "version": 0, "ergebnis": result})
    preview = post(path + "/pruefen", data=draft)
    receipt = post(path + "/uebernehmen", data=dict(draft, vorschau=preview["vorschau"]))
    assert receipt["nummern"] == [f"M{i:04}" for i in range(1, COUNT + 1)]
    checklist = post("/checklisten", data={"name": "Kontrolle", "muenzen": ["M0001"]})
    return series, checklist["id"], api.get(COIN).json()["muenze"]


def image(page, selector):
    img = page.locator(selector).first
    expect(img).to_be_visible()
    img.evaluate("image => image.decode()")
    assert img.evaluate("image => image.naturalWidth > 0 && image.naturalHeight > 0")


def fits(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), page.url


def catalog(page, paths):
    page.goto("/muenzen")
    picture = page.get_by_role("link", name="Fotos und Details für M0001")
    picture.focus()
    image(page, "#comparison .crop img")
    fits(page)
    assert API + "/katalog" in paths and API + "/bestand" not in paths, paths
    assert not any(path.startswith(API + "/fotos/") for path in paths), paths
    page.keyboard.press("Enter")
    expect(page.locator("#detail")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("#detail")).to_be_hidden()
    expect(picture).to_be_focused()

    paths.clear()
    page.goto("/muenzen/M0001")
    expect(page.locator("#did")).to_have_text("M0001")
    image(page, "#detail .crop img")
    image(page, "#blattsicht img")
    fits(page)
    assert COIN + "/ansicht" in paths, paths
    assert API + "/bestand" not in paths and API + "/katalog" not in paths, paths
    page.get_by_text("Alle Hinweise zu diesem Typ").click()
    page.locator("#detail .jahreslink", has_text="1967").click()
    expect(page.locator(".fundorte-inhalt .space strong")).to_have_text("1 Stück")
    expect(page.get_by_role("link", name="Details zu M0002")).to_be_visible()
    assert paths.count(API + "/katalog") == 1, paths


def sheet_and_editor(page, paths, series):
    page.goto("/blaetter?serie=" + series)
    expect(page.locator("#album .pin")).to_have_count(COUNT)
    page.locator(".sheet-index a[data-id=M0001]").click()
    expect(page.locator("#detail")).to_be_visible()
    page.reload()
    expect(page.locator("#detail")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("#detail")).to_be_hidden()
    expect(page.locator(".sheet-index li")).to_have_count(COUNT)
    expect(page.locator("#album .pin")).to_have_count(COUNT)

    paths.clear()
    page.goto("/muenzen/M0001")
    expect(page.locator("#edit")).to_be_visible()
    page.evaluate("""() => {
        const request = window.fetch;
        const gate = new Promise(resolve => window.finishLoad = resolve);
        window.fetch = async (...args) => {
            const response = await request(...args);
            if (args[0] === '/api/v1/katalog') await gate;
            return response;
        };
    }""")
    page.locator("#edit").dblclick()
    page.evaluate("() => finishLoad()")
    expect(page.locator("#editor [name=typ] option")).to_have_count(2)
    assert paths.count(API + "/katalog") == 1, paths
    page.locator("#editor").get_by_role("button", name="Abbrechen").click()


def place_and_photo(page, paths, coin):
    area = "/bereiche/" + coin["bereich"]
    photo = "/fotos/" + coin["fotoVorn"]
    for path, target in [
        ("/aufbewahrung/TEST", area),
        (area, "/muenzen/M0001"),
        (photo, "/muenzen/M0001"),
    ]:
        paths.clear()
        page.goto(path)
        expect(page.locator(f'#content a[href="{target}"]')).to_be_visible()
        if path == photo:
            image(page, "#content .picture img")
        assert API + path + "/ansicht" in paths, paths
        assert not {API + "/bestand", API + "/katalog", API + "/aufnahmen"}.intersection(paths), paths

    paths.clear()
    page.goto("/aufbewahrung?muenze=M0001")
    expect(page.get_by_label("Neuer Aufbewahrungsort")).to_have_value("bereich:" + coin["bereich"])
    expect(page.get_by_label("Reihe (optional)")).to_have_value("1")
    expect(page.get_by_label("Lage im Fach (optional)")).to_have_value("einzeln")
    pocket = page.get_by_label("Fach (optional)", exact=True)
    expect(pocket).to_have_value("1")
    pocket.press("Enter")
    expect(page.locator("#content [role=status]")).to_contain_text("unverändert")
    assert API + "/aufbewahrung" in paths and COIN + "/ansicht" in paths, paths
    assert API + "/bestand" not in paths, paths
    assert COIN + "/ort" not in paths, paths
    assert page.request.get(COIN).json()["muenze"] == coin
    fits(page)


def edit_during_refresh(page, checklist, coin):
    page.goto("/checklisten/" + checklist)
    entry = page.locator("#lists a[data-id=M0001]")
    expect(entry).to_be_visible()
    page.request.patch(COIN, headers=HEADERS, fail_on_status_code=True,
                       data={"version": coin["version"], "beobachtung": "Andere Fassung"})
    # Beide Antworten kommen vom Server. Nur die Auslieferung an die Seite verzögern.
    page.evaluate("""() => {
        const request = window.fetch;
        window.fetch = async (...args) => {
            const response = await request(...args);
            if (args[0] === '/api/v1/katalog') {
                const data = await response.json();
                await new Promise(resolve => window.finishRefresh = resolve);
                response.json = async () => data;
            } else if (args[1]?.method === 'PATCH') {
                await new Promise(resolve => window.finishSave = resolve);
            }
            return response;
        };
        document.dispatchEvent(new Event('visibilitychange'));
    }""")
    page.wait_for_function("() => !!window.finishRefresh")
    entry.press("Enter")
    page.locator("#edit").press("Enter")
    observation = page.locator("#editor [name=beobachtung]")
    expect(observation).to_have_value(coin["beobachtung"])
    observation.fill("Eigener Text")
    page.evaluate("() => { finishRefresh(); return new Promise(requestAnimationFrame); }")
    with page.expect_response(lambda r: r.request.method == "PATCH" and r.url.endswith(COIN)) as saved:
        page.locator("#editor [type=submit]").press("Enter")
    assert saved.value.status == 409
    assert saved.value.request.post_data_json["version"] == coin["version"]
    page.wait_for_function("() => !!window.finishSave")
    expect(page.locator("#editor[inert]")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator("#detail")).to_be_visible()
    page.evaluate("() => finishSave()")
    expect(page.locator("#detailError")).to_contain_text("zwischenzeitlich")
    expect(observation).to_have_value("Eigener Text")
    expect(observation).to_be_editable()
    assert page.request.get(COIN).json()["muenze"]["beobachtung"] == "Andere Fassung"
    page.locator("#editor").get_by_role("button", name="Abbrechen").click()
    expect(page.locator("#editor")).to_have_count(0)


def supplement(page, series, paths):
    paths.clear()
    page.goto("/aufnahmen/" + series)
    page.get_by_role("button", name="Wieder öffnen").press("Enter")
    page.locator("#resumeForm [name=anzahl]").fill(str(COUNT + 1))
    page.locator("#resumeForm [type=submit]").press("Enter")
    expect(page.locator("#draftForm")).to_be_visible()
    image(page, "#draftPhotos img")
    assert API + "/katalog" in paths and API + "/bestand" not in paths, paths
    raw = page.locator("#rawDraft")
    template = json.loads(raw.input_value())
    assert template["fotosatz"]["vorn"] and not template["muenzen"]
    extra = {"serie": series, "muenzen": [
        {"reihe": 1, "fach": COUNT + 1, "typ": "TEST", "typSicher": True, "vorn": [36, 56, 8, 0]},
    ]}

    def load(data):
        page.locator("#resultFile").set_input_files({
            "name": "test.json", "mimeType": "application/json", "buffer": json.dumps(data).encode(),
        })

    load(extra)
    expect(page.locator("#draftError")).to_contain_text("Fotosatz")
    assert json.loads(raw.input_value()) == template
    load(dict(extra, fotosatz=template["fotosatz"]))
    expect(page.locator("#identify")).to_have_value("neu")
    expect(page.locator("#draftError")).to_be_hidden()
    certain = page.locator("#pieceFields [name=typSicher]")
    expect(certain).to_be_checked()
    kind = page.locator("#pieceFields [name=typ]")
    kind.fill("ANDERER")
    expect(certain).not_to_be_checked()
    kind.fill("TEST")
    page.locator("#checkDraft").press("Enter")
    expect(page.locator("#review")).to_be_visible()
    expect(page.locator("#reviewCount")).to_contain_text("1 neu")
    fits(page)
    page.keyboard.press("Escape")
    expect(page.locator("#review")).to_be_hidden()
    assert len(page.request.get(API + "/bestand").json()["muenzen"]) == COUNT


def invalid_responses(page, paths):
    catalog = page.request.get(API + "/katalog").json()
    catalog["muenzen"][0]["version"] = "1"
    for path, endpoint, data, error in [
        ("/aufnahmen/neu", "/sitzung", {"rolle": "unbekannt"}, "#loadStatus"),
        ("/aufbewahrung", "/aufbewahrung", [], "#content [role=alert]"),
        ("/muenzen", "/katalog", catalog, "#error"),
    ]:
        paths.clear()
        page.route("**" + API + endpoint, lambda route: route.fulfill(json=data), times=1)
        page.goto(path)
        expect(page.locator(error)).to_contain_text("Ungültige Antwort")
        assert paths.count(API + endpoint) == 1, paths


def first_page(page, paths):
    # Beide Hintergrundantworten unabhängig anhalten, ohne auf ein bestimmtes Timing zu setzen.
    page.add_init_script("""(() => {
        const request = window.fetch;
        const catalog = new Promise(resolve => window.finishCatalog = resolve);
        const images = new Promise(resolve => window.finishImages = resolve);
        window.fetch = async (...args) => {
            const response = await request(...args);
            if (args[0] === '/api/v1/start' && location.hash === '#ausfall')
                return Response.json({}, {status: 503});
            if (args[0] === '/api/v1/katalog') await catalog;
            if (args[0] === '/api/v1/startbilder') {
                await images;
                if (location.pathname === '/index.html') {
                    const data = await response.json();
                    data.versionen.M0001++;
                    return Response.json(data);
                }
            }
            return response;
        };
    })()""")

    def finish():
        page.evaluate("() => finishCatalog()")
        page.wait_for_function("() => performance.getEntriesByName('katalog-bereit').length === 1")
        assert paths.count(API + "/katalog") == 1, paths

    paths.clear()
    page.goto("/muenzen")
    rows = page.locator("#comparison article")
    picture = page.get_by_role("link", name="Fotos und Details für M0001")
    photo = "#comparison .pair[data-id=M0001] img"
    expect(rows).to_have_count(32)
    expect(page.locator("#loading")).to_be_hidden()
    expect(page.locator("#meta")).to_have_text(f"{COUNT} Münzen")
    expect(page.locator("#hits")).to_contain_text("Suche")
    for selector in ("#export", "#locations", "#pickall", "#typ", "[data-pick=M0001]"):
        expect(page.locator(selector)).to_be_disabled()
    assert not page.evaluate("performance.getEntriesByName('katalog-bereit').length")
    expect(page.locator(photo)).to_have_count(0)
    picture.press("Enter")
    expect(page.locator("#detail")).to_be_visible()
    expect(page.locator("#counter")).to_be_hidden()
    page.evaluate("() => finishImages()")
    image(page, photo)
    assert page.locator(photo).evaluate("""img => {
        window.firstImage = img;
        return img.src.startsWith('data:image/jpeg;base64,') &&
            img.naturalWidth === 96 && img.style.transform === 'rotate(90deg)';
    }""")
    finish()
    expect(page.locator("#counter")).to_have_text(f"1 von {COUNT}")
    page.keyboard.press("Escape")
    expect(picture).to_be_focused()
    expect(page.locator("#export")).to_be_enabled()
    assert page.locator(photo).evaluate("img => window.firstImage === img")
    for endpoint in ("/sitzung", "/start", "/startbilder"):
        assert paths.count(API + endpoint) == 1, (endpoint, paths.count(API + endpoint))

    paths.clear()
    page.goto("/index.html")
    expect(rows).to_have_count(32)
    page.evaluate("() => finishImages()")
    image(page, photo)
    assert page.locator(photo).evaluate("img => new URL(img.src).pathname.startsWith('/api/v1/vorschau/')")
    search = page.locator("#q")
    search.fill("M0033")
    expect(page.locator("#archive-nav a[data-export]")).to_have_attribute("href", "/export?q=M0033")
    expect(page.locator("#comparison")).to_be_hidden()
    expect(page.locator("#hits")).to_contain_text("Suche")
    finish()
    expect(search).to_be_focused()
    expect(search).to_have_value("M0033")
    expect(rows).to_have_count(1)
    expect(rows).to_contain_text("M0033")
    assert urlsplit(page.url).query == "q=M0033"

    for path in ("/muenzen#ausfall", "/muenzen?q=M0033"):
        paths.clear()
        page.goto(path)
        finish()
        expect(rows).to_have_count(1 if "?" in path else 32)
        assert (API + "/start" in paths) == ("?" not in path), paths
        assert API + "/startbilder" not in paths, paths


def links_before_main(context):
    # Die erste Seite muss auch vor Ausführung des Hauptmoduls bedienbar sein.
    page = context.new_page()
    page.set_default_timeout(10000)
    page.route("**/archiv.js", lambda route: route.abort(), times=1)
    page.goto("/muenzen")
    expect(page.locator("#comparison article")).to_have_count(32)
    link = page.locator("#comparison .entry a[data-id=M0001]")
    expect(link).to_be_visible()
    expect(page.locator("#pickall")).to_be_disabled()
    search = page.locator("#q")
    search.fill("M0033")
    expect(page.locator("#archive-nav a[data-export]")).to_have_attribute("href", "/export?q=M0033")
    expect(page.locator("#comparison")).to_be_hidden()
    search.clear()
    link.press("Enter")
    page.wait_for_url("**/muenzen/M0001")
    expect(page.locator("#detail")).to_be_visible()
    page.close()


def details_focus_survives_startup(context):
    page = context.new_page()
    page.set_default_timeout(10000)
    delayed = []
    page.route("**/archiv.js", delayed.append, times=1)
    page.goto("/muenzen", wait_until="commit")
    details = page.locator("#comparison .money a[data-id=M0001]")
    expect(details).to_be_visible()
    details.focus()
    expect(details).to_be_focused()
    delayed.pop().continue_()
    expect(page.locator("#export")).to_be_enabled()
    page.wait_for_function("() => performance.getEntriesByName('katalog-bereit').length === 1")
    expect(details).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.locator("#detail")).to_be_visible()
    page.close()


def collection_views(page, width):
    page.goto("/")
    expect(page.locator(".home h1")).to_have_text("Meine Sammlung")
    expect(page.locator(".subpages.collection a")).to_have_count(5)
    expect(page.locator("#comparison article")).to_have_count(32)
    expect(page.get_by_role("searchbox")).to_have_count(1)
    expect(page.get_by_role("link", name="Export", exact=True)).to_be_visible()
    page.locator(".home summary").press("Enter")
    expect(page.locator(".home-counts strong")).to_have_text([str(COUNT), "1", "1", str(COUNT)])
    image(page, ".home-photo img")
    fits(page)
    if width == 390:
        menu = page.locator(".menu-toggle")
        menu.tap()
        expect(page.locator(".side-tools")).to_be_visible()
        page.keyboard.press("Escape")
        expect(menu).to_be_focused()
        expect(page.locator(".side-tools")).to_be_hidden()
    latest = page.locator(".home-recent a").first
    expect(latest).to_have_attribute("data-id", "M0033")
    latest.press("Enter")
    expect(page.locator("#detail")).to_be_visible()
    page.keyboard.press("Escape")
    expect(latest).to_be_focused()
    search = page.get_by_role("searchbox", name="Suche", exact=True)
    search.fill("M0033")
    search.press("Enter")
    expect(page.locator("#comparison article")).to_have_count(1)
    page.locator("#list-views a[href^='/fotos']").click()
    expect(page.locator("#q")).to_have_value("M0033")
    page.locator("#grid a[data-id=M0033]").first.press("Enter")
    expect(page.locator("#detail")).to_be_visible()
    page.locator(".coin-destinations a", has_text="Zum Blatt").click()
    target = page.locator(".album-cell[data-id=M0033]")
    expect(target).to_have_attribute("aria-current", "true")
    expect(target).to_be_visible()
    expect(page.locator(".album-cell[data-id]")).to_have_count(COUNT)
    image(page, ".album-cell[data-id=M0033] img")
    fits(page)
    if width == 390:
        expect(page.locator(".album-active h2")).to_have_text("Reihe 6")
        page.locator(".album-pick").first.tap()
    first = page.locator(".album-cell[data-id=M0001]")
    first.press("Enter")
    expect(page.locator(".coin-destinations a")).to_have_count(3)
    page.keyboard.press("Escape")
    expect(first).to_be_focused()
    page.locator(".album-body a[href^='/serien']").first.press("Enter")
    expect(page.locator("#seriesResults details[open]").first).to_be_visible()
    page.locator("#seriesReview").check()
    page.wait_for_url("**/serien?*pruefen=1")
    page.goto("/muenzen/M0001")
    page.locator(".coin-destinations a", has_text="Zum Album").click()
    expect(page.locator(".album-recent")).to_be_visible()
    page.locator(".album-card").first.click()
    expect(page.locator(".album-body h1")).to_have_text("Blatt 1")
    page.locator(".album-link", has_text="Zum Album").click()
    page.locator("#album-suche").fill("M0033")
    page.locator("#album-suche").press("Enter")
    expect(page.locator("#box")).to_have_value("TEST")
    expect(page.locator("#comparison article")).to_have_count(1)

    page.goto("/auswertungen")
    expect(page.locator(".stats-body a")).to_have_count(5)
    for section in ("bestand", "mehrfach", "jahrgaenge", "wert", "qualitaet"):
        page.goto("/auswertungen?bereich=" + section)
        expect(page.locator(".stats-body h1")).to_be_visible()
        expect(page.locator(".subpages.reports a[aria-current=page]")).to_have_attribute(
            "href", "/auswertungen?bereich=" + section)
        fits(page)
    page.locator(".stats-body a[href*='filter=bildpaar-fehlt']").click()
    page.get_by_role("link", name="Weiter", exact=True).click()
    hit = page.locator(".stats-body a[data-id]")
    expect(hit).to_have_count(1)
    expect(hit).to_have_attribute("data-id", "M0033")
    hit.press("Enter")
    expect(page.locator("#detail")).to_be_visible()
    page.keyboard.press("Escape")
    expect(hit).to_be_focused()
    assert "seite=2" in page.url
    if width == 390:
        page.set_viewport_size({"width": 320, "height": 780})
        for url in ("/", "/export", "/alben", "/alben?album=TEST", "/serien", "/pruefliste", "/auswertungen", "/verwaltung"):
            page.goto(url)
            expect(page.locator("h1:visible").first).to_be_visible()
            fits(page)
            page.evaluate("document.documentElement.style.fontSize = '200%'")
            fits(page)
        page.set_viewport_size({"width": width, "height": 844})

    for role in ("lesen", "bearbeiten", "verwalten"):
        page.route("**" + API + "/sitzung", lambda route: route.fulfill(json={"rolle": role}), times=1)
        page.goto("/")
        expect(page.locator(".home h1")).to_be_visible()
        expect(page.locator(".home-new")).to_have_count(0 if role == "lesen" else 1)
        expect(page.locator("a[href='/verwaltung']")).to_have_count(1 if role == "verwalten" else 0)
        page.locator(".home summary").click()
        page.locator(".home-recent a").first.click()
        expect(page.locator("#detail")).to_be_visible()
        expect(page.get_by_role("button", name="Foto aufnehmen", exact=True)).to_have_count(0 if role == "lesen" else 1)


def coin_photos(browser, width, height):
    """Einzelbild, Prüfauftrag und Hauptbildpaar in einem eigenen leeren Archiv."""
    with archive() as origin, browser.new_context(
        base_url=origin, viewport={"width": width, "height": height},
        is_mobile=width == 390, has_touch=width == 390,
    ) as context:
        _, _, original = seed(context.request, grid=True)
        page = context.new_page()
        page.set_default_timeout(10000)
        errors, external = [], []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("request", lambda r: external.append(r.url)
                if r.url.startswith(("http:", "https:")) and not r.url.startswith(origin + "/") else None)
        collection_views(page, width)
        page.goto("/muenzen/M0001")
        history = COIN + "/zusatzfotos"
        dialog = page.locator(".sf-dialog")
        start = page.get_by_role("button", name="Foto aufnehmen", exact=True)
        save = dialog.get_by_role("button", name="Speichern und später prüfen")
        pending = page.locator(".sf-eintrag[open]")
        main = page.get_by_role("button", name="Als Hauptbilder verwenden")

        def picture(color):
            # Synthetisches Testbild, je Seite eine andere Farbe.
            data = page.evaluate("""color => {
                const canvas = document.createElement('canvas');
                canvas.width = canvas.height = 96;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = color;
                ctx.fillRect(0, 0, 96, 96);
                return Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
            }""", color)
            return {"name": color + ".png", "mimeType": "image/png", "buffer": bytes(data)}

        start.press("Enter")
        expect(dialog).to_be_visible()
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        expect(page.locator("#detail")).to_be_visible()
        start.tap() if width == 390 else start.click()
        dialog.get_by_label("Rückseite", exact=True).check()
        camera = dialog.locator("input[name=hinten-kamera]")
        expect(camera).to_have_attribute("capture", "environment")
        with page.expect_file_chooser() as picker:
            dialog.get_by_role("button", name="Rückseite mit Kamera aufnehmen").click()
        picker.value.set_files(picture("blue"))
        image(page, ".sf-lokal img")
        dialog.get_by_label("Jahrgang", exact=True).check()
        assert dialog.evaluate("d => d.scrollWidth <= d.clientWidth")
        page.route("**" + history, lambda route: route.fulfill(status=503, json={"error": "Testabbruch"}), times=1)
        save.press("Enter")
        expect(dialog.get_by_role("alert")).to_contain_text("Testabbruch")
        assert not page.request.get(history).json()["fotos"]
        image(page, ".sf-lokal img")
        # Eine parallele Korrektur darf die lokale Aufnahme weder verwerfen noch automatisch freigeben.
        page.request.patch(COIN, headers=HEADERS, fail_on_status_code=True,
                           data={"version": original["version"], "beobachtung": "Geänderte Beobachtung"})
        save.click()
        expect(dialog.locator(".sf-konflikt")).to_contain_text("Geänderte Beobachtung")
        confirm = dialog.locator("[type=submit]")
        expect(confirm).to_be_disabled()
        image(page, ".sf-lokal img")
        expect(dialog.get_by_label("Jahrgang", exact=True)).to_be_checked()
        assert not page.request.get(history).json()["fotos"]
        dialog.locator("[name=abgleich]").check()
        confirm.press("Enter")
        expect(dialog).to_have_count(0)
        expect(pending).to_have_count(1)
        expect(pending).to_contain_text("Jahrgang")
        expect(main).to_have_count(0)
        updated = page.request.get(COIN).json()["muenze"]
        assert updated["beobachtung"] == "Geänderte Beobachtung"
        for field in ("id", "bereich", "reihe", "fach", "fotoVorn", "fotoHinten"):
            assert original[field] == updated[field]
        assert len(page.request.get(API + "/bestand").json()["muenzen"]) == COUNT
        photo, = page.request.get(history).json()["fotos"]
        assert photo["art"] == "hinten" and photo["offen"] and photo["auftraege"] == ["Jahrgang"]
        page.goto("/")
        page.locator(".home summary").click()
        task = page.locator(".home-tasks a[href*='grund=fotos']")
        expect(task.locator("span")).to_have_text("1")
        task.click()
        expect(page.locator("#comparison article")).to_have_count(1)
        expect(page.locator("#comparison article")).to_contain_text("Neues Foto")
        expect(page.locator("#comparison article")).to_contain_text("Jahrgang")
        page.locator("#comparison .pair[data-id=M0001]").press("Enter")
        expect(pending).to_be_visible()
        pending.get_by_text("Im Chat prüfen", exact=True).click()
        text = pending.get_by_label("Auftragstext")
        assert photo["id"] in text.input_value() and "M0001" in text.input_value()
        pending.get_by_label("ChatGPT ohne Archivzugang").check()
        assert photo["id"] not in text.input_value() and "M0001" not in text.input_value()
        expect(pending.locator("a[download]")).to_have_attribute("href", API + "/fotos/" + photo["id"])
        pending.get_by_role("button", name="Manuell prüfen").press("Enter")
        expect(page.locator("#editor")).to_be_visible()
        image(page, ".sf-eintrag[open] .sf-bild img")
        page.locator("#editor").get_by_role("button", name="Abbrechen").click()
        pending.get_by_role("button", name="Als geprüft markieren").click()
        expect(pending).to_have_count(0)
        assert not page.request.get(history).json()["fotos"][0]["offen"]

        start.click()
        dialog.get_by_label("Bildpaar", exact=True).check()
        dialog.locator("[name=vorn]").set_input_files(picture("gold"))
        save.click()
        expect(dialog.get_by_role("alert")).to_contain_text("Rückseite")
        dialog.locator("[name=hinten]").set_input_files(picture("green"))
        expect(dialog.locator(".sf-lokal img")).to_have_count(2)
        save.click()
        expect(main).to_have_count(1)
        # Die eigene Auswahl ändert die Stückversion, das Paar bleibt auswählbar.
        with page.expect_response(lambda r: r.request.method == "PATCH" and r.url.endswith(COIN)):
            page.locator("#detail [data-pick=M0001]").check()
        main.click()
        expect(pending.get_by_text("Hauptbilder", exact=True)).to_be_visible()
        pair, previous = page.request.get(history).json()["fotos"]
        assert pair["art"] == "paar" and not pair["auftraege"] and previous["id"] == photo["id"]
        current = page.request.get(COIN).json()["muenze"]
        assert [current["fotoVorn"], current["fotoHinten"]] == pair["bilder"]
        assert page.locator("#detail").evaluate("d => d.scrollWidth <= d.clientWidth")
        fits(page)
        assert not external, external
        assert not errors, errors


def ods_tables(download):
    """Prüfe das heruntergeladene Dokument unabhängig vom Exportcode."""
    with ZipFile(download.path()) as archive:
        assert archive.infolist()[0].filename == "mimetype"
        assert archive.infolist()[0].compress_type == ZIP_STORED
        assert archive.read("mimetype") == b"application/vnd.oasis.opendocument.spreadsheet"
        ElementTree.fromstring(archive.read("META-INF/manifest.xml"))
        xml = ElementTree.fromstring(archive.read("content.xml"))
        assert not any(key.endswith("}formula") for node in xml.iter() for key in node.attrib)
        table_ns = "{urn:oasis:names:tc:opendocument:xmlns:table:1.0}"
        office = "{urn:oasis:names:tc:opendocument:xmlns:office:1.0}"

        def value(cell):
            if cell.get(office + "value-type") == "float":
                return float(cell.attrib[office + "value"])
            return "".join(
                (p.text or "") + "".join((" " if el.tag.endswith("}s") else "") + (el.tail or "")
                                           for el in p) for p in cell if p.tag.endswith("}p"))

        return {
            tab.attrib[table_ns + "name"]: [
                [value(cell) for cell in row.findall(table_ns + "table-cell")
                 for _ in range(int(cell.get(table_ns + "number-columns-repeated", 1)))]
                for row in tab.iter(table_ns + "table-row")
            ] for tab in xml.iter(table_ns + "table")
        }


def dealer_ods(browser, width, height):
    with archive() as origin, browser.new_context(
        base_url=origin, viewport={"width": width, "height": height}, is_mobile=width == 390,
    ) as context:
        series, _, _ = seed(context.request, dealer=True)
        page = context.new_page()

        def picture(color):
            extra = page.evaluate("""color => {
                const canvas = document.createElement('canvas');
                canvas.width = 96;
                canvas.height = 48;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = color;
                ctx.fillRect(0, 0, 96, 48);
                return Array.from(atob(canvas.toDataURL().split(',')[1]), c => c.charCodeAt(0));
            }""", color)
            return {"name": color + ".png", "mimeType": "image/png", "buffer": bytes(extra)}

        piece = API + "/muenzen/M0033"

        def add_photos(version, **photos):
            return context.request.post(piece + "/zusatzfotos", headers=HEADERS, fail_on_status_code=True,
                                        multipart={"version": str(version), "auftraege": "[]", **photos}).json()

        # Die Münze auf der zweiten Trefferseite erhält ein Randbild und neue Hauptbilder.
        history = add_photos(1, rand=picture("red"))
        history = add_photos(history["version"], vorn=picture("blue"), hinten=picture("green"))
        front, back = history["fotos"][0]["bilder"]
        context.request.post(piece + "/hauptbilder", headers=HEADERS, fail_on_status_code=True,
                             data={"version": history["version"], "fotoVorn": front, "fotoHinten": back})
        page.goto("/muenzen?q=10S")
        expect(page.locator(".home h1")).to_have_text("Meine Sammlung")
        page.locator("#export").press("Enter")
        preview = page.get_by_role("region", name="Münzliste", exact=True)
        output = preview.get_by_role("combobox", name="Ausgabe")
        expect(output).to_be_visible()
        output.select_option(label="ODS · Übersicht")
        note = preview.get_by_role("textbox")
        note.fill("=1+2 & <Rand>")
        save = preview.get_by_role("button", name="ODS herunterladen")
        with page.expect_download() as downloaded:
            save.press("Enter")
        overview = ods_tables(downloaded.value)
        with ZipFile(downloaded.value.path()) as package:
            assert not any(path.startswith("Pictures/") for path in package.namelist())
        assert list(overview) == ["Münzliste", "Unbestimmt"]
        header, row = overview["Münzliste"]
        assert row[header.index("Anzahl")] == 32
        assert row[header.index("Jahr")] == 1963
        assert "Musterserie" in str(row)
        assert "=1+2 & <Rand>" in overview["Unbestimmt"][1]
        for private in ["M0001", "TEST", series, "Privatnotiz", "Geheime Frage", origin]:
            assert private not in str(overview)
        output.select_option(label="ODS · Komplett")
        expect(preview).to_contain_text("Standorte")
        expect(preview).to_contain_text("Original")
        expect(note).to_have_count(0)
        assert preview.evaluate("d => d.scrollWidth <= d.clientWidth")
        requests = []
        page.on("request", lambda r: requests.append(urlsplit(r.url).path))
        quality = preview.get_by_role("checkbox", name="Hohe Bildauflösung")
        expect(quality).not_to_be_checked()
        stalled = []
        page.route("**/api/v1/export.ods", stalled.append, times=1)
        with page.expect_request("**/api/v1/export.ods"):
            save.click()
        preview.get_by_role("button", name="Abbrechen").press("Enter")
        expect(save).to_be_enabled()
        expect(preview.get_by_role("alert")).to_be_empty()
        stalled[0].abort()
        requests.clear()
        page.route("**/api/v1/export.ods", lambda route: route.fulfill(
            status=503, json={"error": "Export belegt."}), times=1)
        save.click()
        expect(preview.get_by_role("alert")).to_contain_text("Export belegt.")
        expect(save).to_be_enabled()
        with page.expect_download() as downloaded:
            save.press("Enter")
        complete = ods_tables(downloaded.value)
        assert requests.count(API + "/export.ods") == 2
        assert not any(path.endswith("/zusatzfotos") or path.startswith(
            (API + "/fotos/", API + "/vorschau/", API + "/bestand")) for path in requests)
        assert len(complete["Münzen"]) == COUNT + 1
        assert "M0033" in str(complete["Münzen"]) and "Privatnotiz" in str(complete["Münzen"])
        assert "Geheime Frage" in str(complete["Münzen"]) and "=1+2" not in str(complete)
        assert series in str(complete["Aufnahmen"])
        assert "Rand" in str(complete["Aufnahmen"])
        with ZipFile(downloaded.value.path()) as package:
            # Excel benötigt die separaten Dokumentteile auch bei automatischen Zellformaten.
            for part in ("styles.xml", "meta.xml"):
                ElementTree.fromstring(package.read(part))
                assert part.encode() in package.read("META-INF/manifest.xml")
            pictures = [path for path in package.namelist() if path.startswith("Pictures/")]
            # Vollständiges Hauptbildpaar, Randbild und ursprüngliche Aufnahme je Münze.
            assert len(pictures) == COUNT + 3
            content = ElementTree.fromstring(package.read("content.xml"))
            images = [el for el in content.iter() if el.tag.endswith("}image")]
            assert len(images) == len(pictures)
            assert all(el.get("{http://www.w3.org/1999/xlink}href") in pictures for el in images)
            for path in pictures:
                assert package.read(path).startswith(b"\xff\xd8")
                assert path.encode() in package.read("content.xml")
                assert path.encode() in package.read("META-INF/manifest.xml")
        assert "Sammler von EUR" in complete["Werte"][0]
        columns, *rows = complete["Aufnahmen"]
        chosen, = [r for r in rows if "Hauptaufnahme · Bildpaar" in r]
        assert chosen[0] == "M0033" and front in chosen and back in chosen
        assert chosen[columns.index("Ausschnitt vorn")] == "48, 24, 48, 0"
        assert chosen[columns.index("Ausschnitt hinten")] == "48, 24, 48, 0"
        assert "1964" in str(complete["Werte"]) and "3,45" in str(complete["Werte"])
        assert "3,45" not in str(overview)
        output.select_option(label="ODS · Übersicht")
        expect(note).to_have_value("=1+2 & <Rand>")
        preview.get_by_role("link", name="Zurück zur Suche").click()
        page.locator("#q").fill("10S 1963")
        expect(page.locator("#hits")).to_contain_text("32 Münzen")
        page.get_by_role("link", name="Export", exact=True).click()
        output.select_option(label="ODS · Komplett")
        quality.check()
        with page.expect_request("**/api/v1/export.ods") as req, page.expect_download() as downloaded:
            save.click()
        payload = req.value.post_data_json
        assert payload["hoch"] and len(payload["muenzen"]) == 32
        assert all(set(m) == {"id", "version"} for m in payload["muenzen"])
        filtered = ods_tables(downloaded.value)
        assert len(filtered["Münzen"]) == 33 and "M0033" not in str(filtered)
        with ZipFile(downloaded.value.path()) as package:
            assert len([p for p in package.namelist() if p.startswith("Pictures/")]) == 32


def export_page(browser, width, height):
    with archive() as origin, browser.new_context(
        base_url=origin, viewport={"width": width, "height": height}, is_mobile=width == 390,
    ) as context:
        seed(context.request, dealer=True)
        page = context.new_page()
        page.goto("/export")
        expect(page.get_by_role("heading", level=1)).to_have_text("Münzliste")
        expect(page.get_by_role("combobox", name="Umfang")).to_have_value("alle")
        expect(page.locator("#haendler").get_by_role("status")).to_contain_text("33 Münzen")
        fits(page)
        page.goto("/pruefliste?grund=jahr")
        expect(page.locator("#comparison article")).to_have_count(1)
        page.get_by_role("link", name="Export", exact=True).press("Enter")
        expect(page.locator("#haendler").get_by_role("status")).to_contain_text("1 Münze")
        page.get_by_role("combobox", name="Ausgabe").select_option("csv")
        with page.expect_download() as downloaded:
            page.get_by_role("button", name="CSV herunterladen").click()
        csv = downloaded.value.path().read_text()
        assert "M0033" in csv and "M0001" not in csv
        page.get_by_role("link", name="Zurück zur Suche").click()
        expect(page.locator("#reason")).to_have_value("jahr")
        page.goto("/?q=10S&seite=2")
        expect(page.locator("#comparison article")).to_have_count(1)
        page.get_by_role("link", name="Export", exact=True).click()
        expect(page.locator("#haendler").get_by_role("status")).to_contain_text("33 Münzen")
        page.get_by_role("link", name="Zurück zur Suche").click()
        expect(page.locator("#comparison article")).to_have_count(1)
        assert "seite=2" in page.url


def dealer_pdf(browser, width, height):
    with archive() as origin, browser.new_context(
        base_url=origin, viewport={"width": width, "height": height}, is_mobile=width == 390,
    ) as context:
        seed(context.request, dealer=True)
        page = context.new_page()
        page.goto("/muenzen?q=10S+1963")
        trigger = page.get_by_role("link", name="Export", exact=True)
        expect(trigger).to_be_enabled()
        expect(trigger).to_have_attribute("href", "/export?q=10S+1963")
        trigger.press("Enter")
        expect(trigger).to_have_attribute("aria-current", "page")
        expect(page.get_by_role("heading", level=1)).to_have_text("Münzliste")
        preview = page.get_by_role("region", name="Münzliste", exact=True)
        expect(preview).to_contain_text("32x 10S, 1963")
        expect(preview).not_to_contain_text("Noch nicht eindeutig bestimmt")
        for part in ["Prägeserie", "Musterserie", "Adler", "7 g", "25 mm", "geriffelt"]:
            expect(preview).to_contain_text(part)
        scope = preview.get_by_label("Umfang")
        scope.select_option(label="Gesamte Sammlung")
        expect(preview).to_contain_text("33 Münzen")
        expect(preview).to_contain_text("Noch nicht eindeutig bestimmt")
        note = preview.get_by_role("textbox")
        expect(note).to_have_value("Kerbe am Rand. Privatnotiz")
        note.fill("")
        scope.select_option(label="Bestätigte Suchtreffer")
        scope.select_option(label="Gesamte Sammlung")
        expect(note).to_have_value("")
        note.fill("Kerbe am Rand.")
        scope.select_option(label="Bestätigte Suchtreffer")
        scope.select_option(label="Gesamte Sammlung")
        expect(note).to_have_value("Kerbe am Rand.")
        assert preview.evaluate("d => d.scrollWidth <= d.clientWidth")
        with page.expect_download() as download:
            preview.get_by_role("button", name="PDF herunterladen").press("Enter")
        assert unicodedata.normalize("NFC", download.value.suggested_filename) == "Münzliste.pdf"
        pdf = PdfReader(download.value.path())
        assert pdf.metadata.title == "Münzliste"
        text = " ".join(" ".join(sheet.extract_text() for sheet in pdf.pages).split())
        for part in ["Österreich", "Silber", "32x 10S, 1963", "Noch nicht eindeutig bestimmt",
                     "Münzliste", "Adler", "Kerbe am Rand.", "Prägeserie", "Musterserie", "25 mm", "geriffelt"]:
            assert part in text, (part, text)
        for private in ["Privatnotiz", "Geheime Frage", "M0001", "TEST", "Ankaufsanfrage", origin]:
            assert private not in text + str(pdf.metadata)
        assert not any(sheet.images for sheet in pdf.pages)
        assert "33 Münzen" in text
        assert abs(float(pdf.pages[0].mediabox.width) - 595) < 1
        assert context.request.get(API + "/muenzen/M0033").json()["muenze"]["beobachtung"] == "Kerbe am Rand. Privatnotiz"
        preview.get_by_role("link", name="Zurück zur Suche").click()
        expect(page.locator("#q")).to_have_value("10S 1963")
        page.locator("#q").fill("10S")
        expect(page.locator("#hits")).to_contain_text("33 Münzen")
        trigger.click()
        expect(preview).to_contain_text("33 Münzen")
        expect(note).to_have_value("Kerbe am Rand. Privatnotiz")
        preview.get_by_role("link", name="Zurück zur Suche").click()
        page.locator("#q").fill("10S 1999")
        expect(page.locator("#export")).to_be_disabled()
        trigger.click()
        expect(preview.get_by_role("button", name="PDF herunterladen")).to_be_disabled()
        expect(preview).not_to_contain_text("32x 10S, 1963")

        # Jede Folgeseite muss erkennen lassen, dass die Zuordnung unsicher ist.
        preview.get_by_role("link", name="Zurück zur Suche").click()
        page.locator("#q").fill("10S")
        expect(page.locator("#hits")).to_contain_text("33 Münzen")
        trigger.click()
        note.fill("Schwach erkennbarer Rand. " * 300 + "Ende der Beobachtung")
        with page.expect_download() as long_download:
            preview.get_by_role("button", name="PDF herunterladen").click()
        pages = PdfReader(long_download.value.path()).pages
        assert len(pages) > 1
        contents = [sheet.extract_text() for sheet in pages]
        assert sum(text.count("Schwach") for text in contents) == 300
        for number, content in enumerate(contents, 1):
            if "Schwach" in content:
                assert "Noch nicht eindeutig bestimmt" in content
            assert f"{number} / {len(contents)}" in content
        assert "Ende der Beobachtung" in contents[-1]


def run(browser, width, height):
    with archive() as origin, browser.new_context(
        base_url=origin, viewport={"width": width, "height": height}, is_mobile=width == 390,
    ) as context:
        series, checklist, coin = seed(context.request)
        page = context.new_page()
        page.set_default_timeout(10000)
        errors, paths = [], []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("request", lambda request: paths.append(urlsplit(request.url).path))
        catalog(page, paths)
        sheet_and_editor(page, paths, series)
        place_and_photo(page, paths, coin)
        edit_during_refresh(page, checklist, coin)
        supplement(page, series, paths)
        invalid_responses(page, paths)
        first_page(page, paths)
        links_before_main(context)
        details_focus_survives_startup(context)
        assert not errors, errors


if __name__ == "__main__":
    with sync_playwright() as playwright:
        for engine in (playwright.chromium, playwright.webkit):
            with engine.launch() as browser:
                for width, height in ((390, 844), (1440, 960)):
                    print(f"{engine.name} · {width} × {height}", flush=True)
                    export_page(browser, width, height)
                    dealer_pdf(browser, width, height)
                    dealer_ods(browser, width, height)
                    run(browser, width, height)
                    coin_photos(browser, width, height)
