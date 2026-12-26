#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Eine ausgewählte Serie über den festen SSH-Zugang übertragen."""
import argparse
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
from contextlib import ExitStack


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--vorn", type=Path)
    mode.add_argument("--paar", type=Path, action="append", nargs=2, metavar=("VORN", "HINTEN"))
    parser.add_argument("--hinten", type=Path)
    parser.add_argument("--detail", type=Path, action="append", default=[])
    args = parser.parse_args()
    manifest = {"serie": json.load(sys.stdin), "bilder": []}
    if not isinstance(manifest["serie"], dict) or "umsortieren" in manifest["serie"]:
        parser.error("Serienangaben oder Tauschauftrag als Objekt angeben.")
    if args.paar:
        if args.hinten or args.detail or len(args.paar) > 12:
            parser.error("Ein bis zwölf Bildpaare ohne weitere Bilder angeben.")
        seats = manifest["serie"].get("plaetze")
        if not isinstance(seats, list) or len(seats) != len(args.paar):
            parser.error("Je Platz genau ein Bildpaar angeben.")
        manifest["serie"] = {"umsortieren": manifest["serie"]}
        photos = [(side, path) for pair in args.paar for side, path in zip(("vorn", "hinten"), pair)]
    else:
        photos = [("vorn", args.vorn)]
        if args.hinten:
            photos.append(("hinten", args.hinten))
        photos.extend(("detail", file) for file in args.detail)
        if len(args.detail) > 4:
            parser.error("Höchstens vier Detailbilder.")
    with ExitStack() as stack:
        inputs = []
        for side, path in photos:
            if Path(os.path.abspath(path)) != path.resolve(strict=True) or not path.is_file():
                parser.error("Nur reguläre Dateien ohne Verweise auswählen.")
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            image = stack.enter_context(os.fdopen(fd, "rb"))
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 30 * 1024**2:
                parser.error("Nur Bilder bis 30 MiB.")
            manifest["bilder"].append((side, info.st_size))
            inputs.append(image)
        header = json.dumps(manifest, ensure_ascii=False).encode()
        total = 4 + len(header) + sum(n for _, n in manifest["bilder"])
        if len(header) > 16384 or total > 120 * 1024**2:
            parser.error("Eingabe zu groß.")
        with subprocess.Popen(["/usr/bin/ssh", "-T", "-F", str(Path.home() / ".ssh/numismatik.conf"), "-o", "BatchMode=yes",
                               "numismatik-codex", "import"], stdin=subprocess.PIPE) as proc:
            with proc.stdin as stream:
                stream.write(len(header).to_bytes(4, "big") + header)
                for image, (_, size) in zip(inputs, manifest["bilder"]):
                    while size:
                        chunk = image.read(min(size, 256 * 1024))
                        if not chunk:
                            raise ValueError()
                        stream.write(chunk)
                        size -= len(chunk)
            return proc.wait()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError):
        sys.exit("Import abgebrochen. Dateiauswahl, Serienangaben und Verbindung prüfen.")
