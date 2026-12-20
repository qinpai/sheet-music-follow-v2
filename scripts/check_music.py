"""Check the ten exam scores against a separate reading of the printed staves.

Usage: python scripts/check_music.py [path/to/app/data]
The optional path also works for the built site or the ranking service's data.
"""
import json
import re
import sys
from pathlib import Path

# 中国传统音乐鉴赏期末五线谱.pdf，按原谱换行，空格分小节。
# C = C4，c = C5，逗号降一个八度。数字以十六分音符为单位，z 休止，- 延续前音。
# 21 第 29 小节第 4 音原印二分 G4，会多出一拍。沿用第 17、21、25 小节的四分 G4。
STAVES = """
3 2/4
G4c4 A2G2E4 E2G2E2D2 C8 A2c2E2G2 A4E4 G8
A2G2E2A2 G8 A2G2E2A2 G8 G4c4 A2G2E4 G2D2E2D2
C8 C4C2E2 D8 A2c2A2c2 d4A4 G8 C4C2E2
D8 A2c2A2c2 d4A4 G6A2 D2E2G2A2 G8 -G4z4
8 2/4
G2E2G4 G2E2C4 G2G2E4 G2E2C4 C2G2G2G2 G2E2G4
G2E2C4 G2C2G2E2 C2C2E4 G2E2C4 C2C2G2E2 C2C2E4 G2E2C4
18 2/4
c4G2E2 C4E2G2 C4E2G2 c4c4 F2A2A2A2 E2G2G2G2
D2F2E2D2 C4z4 c4G2E2 C4E2G2 C4E2G2 c4c4
F2A2A2A2 E2G2G2G2 D2F2E2D2 C4z4 c4c4 B2d2G4
d4d4 c2e2G4 F2A2A2A2 E2G2G2G2 D2F2E2D2 C4z4
19 4/4
E4G4A8 D4C4A,8 G4c4A4G4 E12z4
E4G4A8 D4C4A,8 C4D4G4C4 A,12z4
21 4/4
E4A4A4E4 G4A2G2A8 A4E4G4A2G2 E16
A,4D4D4A,4 C4D2C2D8 D4A,4C4D2C2 A,16
E4A4A4E4 G4A2G2A8 A4E4G4A2G2 E16
A,4D4D4A,4 C4D2C2D4C2D2 E4A4B2A2G4 A12A2B2
c4B2A2G4E4 A12E2G2 A4c4B2A2G2A2 E12A2B2
c4B2A2G4E4 A12E2G2 A4c4d2c2B2A2 B12E4
c4B2A2G4E4 A4G2F2E4C2D2 E4A4G4A2G2 A12E4
c4B2A2G4E4 A4G2F2E4C2D2 E4c4B4A2G2 A16
24 2/4
G2G2c2c2 B2B2d4 F1E1D1E1F1E1F1G1 A2G2E4 G2G2c2c2
B2B2d4 F1E1D1E1F1G1A1B1 c2c2c4 E4F1E1D1E1 F2E2D4 F1E1D1E1F1G1A1B1
A2G2E4 E4F1E1D1E1 F2E2D4 F1E1D1E1F1G1A1B1 c2c2c4
28 4/4
A2A1B1c2B2A4E4 A2A1B1c2B2A8 A2A1B1c2B2A4E4 A2A1B1c2B2A8
A,2A,1C1D2E1F1E4D4 A,2A,1C1D2E1F1E8 A,2A,1C1D2E1F1E4D4 E2C1D1C2B,2A,8
A2E1E1A2E1E1A4E2G1A1 G2E1D1C2G2E8 A,2A,1C1D2E1F1E4D4 E2C1D1C2B,2A,8
29 2/4
c4G4 E2E1F1G4 c1B1c1d1c1B1c1d1 c1B1c1d1c4
c2c1d1B2B1c1 A2A1B1G4 F2F1G1E2E1F1 D2D1E1C4 C1D1E1F1G2G2
C1D1E1F1G4 C1D1E1F1G2G2 C1D1E1F1G4 A2A1c1B2B1d1 c4c4
32 2/4
A,2A,1A,1A,2A,2 E2C1D1C2A,2 E2A2D2E1G1 A4A1G1A1c1
E2A1A1A2G2 E1G1E1D1C2A,2 G,2A,2E2C1D1 A,8
A2A1c1A2G2 E2A1c1A2G2 E1D1E1G1A2A,2 D4D1C1D1E1
G2A1G1E2G1E1 D2E1D1C2A,2 G,2A,2E2C1D1 A,8
34 3/4
G4c4c4 E4G4G4 C6C2E4 G12 G4c4c4 E4A4A4
D6D2E4 A,12 C4G,4E4 D4C4F4 A6E2G4 D12
E4G4c4 A4G4E4 F6E2D4 C12 E4A4A4 F4c4c4
B6A2G2A2 E12 G4e4e4 d4c2B2A4 G6A2B4 c12
"""
PITCHES = dict(zip("CDEFGABcde", (60, 62, 64, 65, 67, 69, 71, 72, 74, 76)))
TOKEN = re.compile(r"(-?)([A-Gcdez])(,?)(\d+)")


def read_score(lines, beats):
    notes = []
    heads = rests = 0
    measures = " ".join(lines).split()
    for bar, measure in enumerate(measures):
        tick = pos = 0
        while pos < len(measure):
            token = TOKEN.match(measure, pos)
            if not token:
                raise ValueError(measure[pos:])
            tie, letter, low, length = token.groups()
            pos = token.end()
            start = bar * beats + tick / 4
            tick += int(length)
            if letter == "z":
                rests += 1
                continue
            heads += 1
            midi = PITCHES[letter] - (12 if low else 0)
            if tie:
                prev = notes[-1]
                if prev["p"] != midi or prev["s"] + prev["d"] != start:
                    raise ValueError(f"Invalid tie in bar {bar + 1}")
                prev["d"] += int(length) / 4
            else:
                notes.append(dict(p=midi, s=start, d=int(length) / 4, bar=bar))
        if tick != 4 * beats:
            raise ValueError(f"Bar {bar + 1} has {tick / 4} beats: {measure}")
    return notes, len(measures), heads, rests


def check(data):
    pieces = json.loads((data / "pieces.json").read_text(encoding="utf8"))["pieces"]
    actual = json.loads((data / "notes.json").read_text(encoding="utf8"))
    scores = re.split(r"(?m)(?=^\d+ )", STAVES.strip())
    scores = [s.splitlines() for s in scores if s]
    ids = [s[0].split()[0] for s in scores]
    if [str(p["id"]) for p in pieces] != ids or set(actual) != set(ids):
        raise ValueError("Unexpected piece IDs or order")
    errors = []
    total = [0] * 4
    for score, piece in zip(scores, pieces):
        key, meter = score[0].split()
        beats = int(meter.split("/")[0])
        notes, bars, heads, rests = read_score(score[1:], beats)
        stats = [bars, heads, len(notes), rests]
        total = [a + b for a, b in zip(total, stats)]
        print(f"{key:>2}: {bars} bars, {heads} noteheads, {len(notes)} attacks, {rests} rests")
        expected = dict(no=key.zfill(2), meter=meter, bpb=beats, bars=bars,
                        beats=bars * beats, noteCount=len(notes), lastBeat=notes[-1]["s"] + 1)
        for field, value in expected.items():
            if piece.get(field) != value:
                errors.append(f"{key} {field}: expected {value}, got {piece.get(field)}")
        for bar in range(bars):
            want = [n for n in notes if n["bar"] == bar]
            got = [n for n in actual[key] if n["bar"] == bar]
            if want != got:
                errors.append(f"{key} bar {bar + 1}: expected {want}, got {got}")
        if actual[key] != notes and not any(e.startswith(f"{key} bar ") for e in errors):
            errors.append(f"{key}: unexpected note order or out-of-range bar")
    if errors:
        raise SystemExit("\n".join(errors))
    print("OK: {} bars, {} noteheads, {} attacks, {} rests".format(*total))


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    default = root / "data"
    check(Path(sys.argv[1]) if len(sys.argv) > 1 else default)
