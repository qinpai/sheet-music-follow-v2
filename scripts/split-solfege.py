#!/usr/bin/env python3
"""把 solfege-samples 的半音阶录音切成单音文件。

用法：
    python scripts/split-solfege.py <scale<b>-<e>.wav> <输出目录>

上游录音按音高连续录制，每个音占 2 秒，其中前 1.75 秒是发声、后 0.25 秒是间隔。
起止音从文件名读取（如 scale48-83.wav 表示 48 到 83；chengu 声库是 scale36-81.wav）。
切出来的文件名用 MIDI 音高，例如 60.wav。
"""

import re
import sys
import wave
from pathlib import Path


def note_range(path):
    m = re.search(r"scale(\d+)-(\d+)", path.name)
    if not m:
        raise SystemExit("文件名里没有 scale<起>-<止>，请手动指定范围后再切")
    return int(m.group(1)), int(m.group(2))


def main():
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    dst.mkdir(parents=True, exist_ok=True)
    lo, hi = note_range(src)

    with wave.open(str(src), "rb") as f:
        if f.getnchannels() != 1:
            raise SystemExit("只支持单声道录音")
        rate, width, total = f.getframerate(), f.getsampwidth(), f.getnframes()
        step = 2 * rate
        on = int(1.75 * rate)
        want = step * (hi - lo + 1)
        if total != want:
            raise SystemExit(f"帧数不符：{total}，期望 {want}")

        for pitch in range(lo, hi + 1):
            data = f.readframes(on)
            with wave.open(str(dst / f"{pitch}.wav"), "wb") as g:
                g.setnchannels(1)
                g.setsampwidth(width)
                g.setframerate(rate)
                g.writeframes(data)
            f.readframes(step - on)

    print(f"完成：{lo}–{hi} 共 {hi - lo + 1} 个文件 → {dst}")


if __name__ == "__main__":
    main()
