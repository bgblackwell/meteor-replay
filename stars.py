"""Trim the d3-celestial star maps down to what the sky view needs.

Run:  python3 stars.py
In:   raw/stars.6.json                 (every star down to magnitude 6, about 5,000)
      raw/constellations.lines.json    (the stick figures of the 88 constellations)
      raw/mw.json                      (the Milky Way, as 5 outlines from faint to dense)
Out:  stars.js, milkyway.js

Raw files: https://github.com/ofrohn/d3-celestial/tree/master/data
Data credit: d3-celestial by Olaf Frohn, BSD-3-Clause; star data from Hipparcos
"""
import json
import math

# The files are GeoJSON, a map format: "longitude" is right ascension, from -180 to 180.
# Sky maps count RA from 0 to 360, so shift it back.
ra = lambda lon: round(lon % 360, 4)
dec = lambda lat: round(lat, 4)

# The 88 constellations by their official three-letter abbreviations (IAU).
NAMES = dict(line.split(" ", 1) for line in """
And Andromeda
Ant Antlia
Aps Apus
Aql Aquila
Aqr Aquarius
Ara Ara
Ari Aries
Aur Auriga
Boo Boötes
CMa Canis Major
CMi Canis Minor
CVn Canes Venatici
Cae Caelum
Cam Camelopardalis
Cap Capricornus
Car Carina
Cas Cassiopeia
Cen Centaurus
Cep Cepheus
Cet Cetus
Cha Chamaeleon
Cir Circinus
Cnc Cancer
Col Columba
Com Coma Berenices
CrA Corona Australis
CrB Corona Borealis
Crt Crater
Cru Crux
Crv Corvus
Cyg Cygnus
Del Delphinus
Dor Dorado
Dra Draco
Equ Equuleus
Eri Eridanus
For Fornax
Gem Gemini
Gru Grus
Her Hercules
Hor Horologium
Hya Hydra
Hyi Hydrus
Ind Indus
LMi Leo Minor
Lac Lacerta
Leo Leo
Lep Lepus
Lib Libra
Lup Lupus
Lyn Lynx
Lyr Lyra
Men Mensa
Mic Microscopium
Mon Monoceros
Mus Musca
Nor Norma
Oct Octans
Oph Ophiuchus
Ori Orion
Pav Pavo
Peg Pegasus
Per Perseus
Phe Phoenix
Pic Pictor
PsA Piscis Austrinus
Psc Pisces
Pup Puppis
Pyx Pyxis
Ret Reticulum
Scl Sculptor
Sco Scorpius
Sct Scutum
Ser Serpens
Sex Sextans
Sge Sagitta
Sgr Sagittarius
Tau Taurus
Tel Telescopium
TrA Triangulum Australe
Tri Triangulum
Tuc Tucana
UMa Ursa Major
UMi Ursa Minor
Vel Vela
Vir Virgo
Vol Volans
Vul Vulpecula
""".strip().splitlines())


def number(value, default):
    try:
        return round(float(value), 2)
    except (TypeError, ValueError):
        return default              # a few stars have no color measured


def middle(points):
    """The spot in the middle of a figure's stars: average them as arrows from the Earth."""
    x = y = z = 0.0
    for r, d in points:
        r, d = math.radians(r), math.radians(d)
        x += math.cos(d) * math.cos(r)
        y += math.cos(d) * math.sin(r)
        z += math.sin(d)
    return [ra(math.degrees(math.atan2(y, x))), dec(math.degrees(math.atan2(z, math.hypot(x, y))))]


stars = []
for f in json.load(open("raw/stars.6.json"))["features"]:
    lon, lat = f["geometry"]["coordinates"]
    p = f["properties"]
    mag = number(p.get("mag"), None)
    if mag is None or mag > 6:
        continue
    stars.append([ra(lon), dec(lat), mag, number(p.get("bv"), 0.6)])  # 0.6 = sun-like, if unknown

figures = []
for f in json.load(open("raw/constellations.lines.json"))["features"]:
    lines = [[[ra(lon), dec(lat)] for lon, lat in line] for line in f["geometry"]["coordinates"]]
    corners = {tuple(p) for line in lines for p in line}   # each star once
    # Serpens comes in two pieces, head and tail, so it gets two labels.
    figures.append({"id": f["id"], "name": NAMES[f["id"]], "label": middle(corners), "lines": lines})

with open("stars.js", "w") as out:
    out.write("// Made by stars.py. Data: d3-celestial by Olaf Frohn, BSD-3-Clause; star data from Hipparcos.\n")
    out.write("// STARS: [RA, Dec, magnitude, B-V color], degrees, year 2000 grid.\n")
    out.write("const STARS = [\n")
    out.write(",\n".join(json.dumps(s, separators=(",", ":")) for s in stars))
    out.write("\n];\nconst CONSTELLATIONS = [\n")
    out.write(",\n".join(json.dumps(c, separators=(",", ":"), ensure_ascii=False) for c in figures))
    out.write("\n];\n")

# The Milky Way: each outline is a set of rings (an outer edge, sometimes with holes).
# Keep a point only once it is 0.4 degrees from the last one kept: plenty for a soft glow.
def thin(ring):
    kept = [ring[0]]
    for lon, lat in ring[1:]:
        plon, plat = kept[-1]
        step = math.hypot((lon - plon + 180) % 360 - 180, lat - plat)
        if step >= 0.4:
            kept.append([lon, lat])
    return [[ra(lon), dec(lat)] for lon, lat in kept] if len(kept) > 3 else None

layers = []
for level, f in enumerate(json.load(open("raw/mw.json"))["features"], 1):
    rings = [r for poly in f["geometry"]["coordinates"] for r in map(thin, poly) if r]
    layers.append({"level": level, "rings": rings})

with open("milkyway.js", "w") as out:
    out.write("// Made by stars.py. Data: d3-celestial by Olaf Frohn, BSD-3-Clause.\n")
    out.write("// MILKY_WAY: 5 layers from faint to dense; each ring is [RA, Dec] points, degrees, year 2000 grid.\n")
    out.write("const MILKY_WAY = " + json.dumps(layers, separators=(",", ":")) + ";\n")

points = sum(len(r) for layer in layers for r in layer["rings"])
print(f"{len(stars)} stars, {len(figures)} constellation figures, Milky Way {points} points")
