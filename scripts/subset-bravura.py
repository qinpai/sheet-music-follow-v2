#!/usr/bin/env python3
"""从完整 Bravura 源字体重建网页使用的 Bravura 字体子集。"""

import argparse
from pathlib import Path

from fontTools import subset

ROOT = Path(__file__).resolve().parents[1]
CODEPOINTS = {
    0xE050, 0x1D11E,
    *range(0xE080, 0xE08A),
    0xE0A2,
    *range(0xE240, 0xE244),
    0xE260, 0xE261, 0xE262,
    *range(0xE4E3, 0xE4E8),
}


def name_subset(font) -> None:
    """保留原作者与许可，给精简版独立的字体名。"""
    family = "StudyScore"
    names = {1: family, 3: "StudyScore-Regular-1", 4: family + " Regular",
             6: family + "-Regular", 16: family}
    for record in font["name"].names:
        if record.nameID in names:
            record.string = names[record.nameID].encode(record.getEncoding())
    if "CFF " in font:
        cff = font["CFF "].cff
        cff.fontNames[0] = names[6]
        top = cff.topDictIndex[0]
        top.FamilyName = family
        top.FullName = names[4]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, nargs="?", default=ROOT / "bravura.otf",
                        help="完整 Bravura 源字体的路径")
    source = parser.parse_args().source
    options = subset.Options()
    options.recalc_timestamp = False
    font = subset.load_font(source, options)
    missing = CODEPOINTS - font.getBestCmap().keys()
    if missing:
        raise ValueError("源字体缺字：" + ", ".join(f"U+{cp:X}" for cp in sorted(missing)))
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(unicodes=CODEPOINTS)
    subsetter.subset(font)
    name_subset(font)
    subset.save_font(font, ROOT / "bravura-subset.otf", options)


if __name__ == "__main__":
    main()
