#!/usr/bin/env python3
"""Bygger prøveversionen (Claude-artifact) ud fra apps/alpha/index.html.
Prøven kører uden server: eksempeldata, Google Fonts i stedet for /assets/fonts, ingen Log ud.
Brug: python3 scripts/byg-proeve.py <ud-fil>"""
import sys, pathlib
rod = pathlib.Path(__file__).resolve().parent.parent
src = (rod / "apps/alpha/index.html").read_text(encoding="utf8").split("\n")
HOVED = '''<!DOCTYPE html>
<html lang="da"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ocab Alpha Sagsoversigt</title>
<meta name="claude:search" content="Klikbar prøve af et sagsstyringssystem til skadeservice på dansk, med mørkeblå sidemenu og rolige hvide tabeller. Man ser sine egne sager, åbner en sag med kasser for stamdata, billeder, screening og økonomi, og registrerer udlån og retur af arbejdsmateriel som rullestillads fra lageret. Ligner et internt kontorsystem eller CRM.">
<meta name="claude:viewport-fit-sides" content="cover">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow:wght@400;500;600&family=Barlow+Semi+Condensed:wght@500;600&display=swap">'''
i = next(n for n, l in enumerate(src) if l.startswith("<style>"))
krop = [l for l in src[i:] if not l.startswith("@font-face")]
s = HOVED + "\n" + "\n".join(krop)
a = '<form id="logud" class="logud"'
assert s.count(a) == 1 and "const SERVER=false;" in s
s = s.replace(a, '<form id="logud" hidden class="logud"')
# PDF: logo og pdf-lib lægges direkte i prøven (den kan ikke hente fra /assets)
import base64
logo = base64.b64encode((rod / "apps/alpha/public/logo-rapport.png").read_bytes()).decode()
b = 'const RAP_LOGO="/assets/logo-rapport.png"'
assert s.count(b) == 1
s = s.replace(b, 'const RAP_LOGO="data:image/png;base64,' + logo + '"')
lib = (rod / "apps/alpha/public/pdf-lib.min.js").read_text(encoding="utf8").replace("\ufffd", "\\ufffd")  # artifacts tillader ikke U+FFFD; i JS-strenge er escape det samme
assert "</script" not in lib
i = s.index("<script>")
qr = (rod / "apps/alpha/public/qrcode.js").read_text(encoding="utf8")  # QR-mærkater til materiel
assert "</script" not in qr and "\ufffd" not in qr
s = s[:i] + "<script>" + lib + "</script>\n<script>" + qr + "</script>\n" + s[i:]
pathlib.Path(sys.argv[1]).write_text(s, encoding="utf8")
print("ok", len(s))
