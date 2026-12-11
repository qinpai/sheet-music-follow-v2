#!/usr/bin/env python3
"""将 MIDI 音高命名的散装采样或旧版 .bin 包转换为同级 JSON 采样包。"""

import argparse
import io
import json
import math
import struct
import wave
from base64 import b64encode
from pathlib import Path
from tempfile import TemporaryDirectory

FORMATS = ("mp3", "wav")


def midi_pitch(stem: str) -> int:
    if not stem.isascii() or not stem.isdecimal() or not 0 <= int(stem) <= 127:
        raise ValueError(f"无效的 MIDI 音高：{stem}")
    return int(stem)


def read_directory(directory: Path, audio_format: str) -> dict[int, bytes]:
    samples: dict[int, bytes] = {}
    for path in directory.glob(f"*.{audio_format}"):
        if not path.is_file():
            continue
        pitch = midi_pitch(path.stem)
        if pitch in samples:
            raise ValueError(f"MIDI 音高重复：{path}")
        data = path.read_bytes()
        if not data:
            raise ValueError(f"采样文件为空：{path}")
        samples[pitch] = data
    if not samples:
        raise ValueError(f"{directory} 中没有 .{audio_format} 采样")
    return samples


def read_legacy_pack(source: Path) -> tuple[str, dict[int, bytes]]:
    raw = source.read_bytes()
    if len(raw) < 4:
        raise ValueError(f"旧采样包缺少头部：{source}")
    data_start = 4 + struct.unpack_from(">I", raw)[0]
    if data_start > len(raw):
        raise ValueError(f"旧采样包头部超出文件范围：{source}")
    header = json.loads(raw[4:data_start].decode("utf-8"))
    if not isinstance(header, dict):
        raise ValueError(f"旧采样包索引无效：{source}")
    audio_format = header.get("format")
    entries = header.get("entries")
    if audio_format not in FORMATS or not isinstance(entries, dict) or not entries:
        raise ValueError(f"旧采样包格式或索引无效：{source}")

    samples: dict[int, bytes] = {}
    for key, entry in entries.items():
        pitch = midi_pitch(key)
        if str(pitch) != key or not isinstance(entry, list) or len(entry) != 2:
            raise ValueError(f"旧采样包条目无效：{key}")
        offset, length = entry
        # 旧索引的偏移以音频数据区起点为基准。
        if (type(offset) is not int or type(length) is not int
                or offset < 0 or length <= 0 or offset + length > len(raw) - data_start):
            raise ValueError(f"旧采样包条目范围无效：{key}")
        start = data_start + offset
        samples[pitch] = raw[start:start + length]
    return audio_format, samples


def prepare_wav(data: bytes, encode: str | None) -> tuple[bytes, list[float], float]:
    import numpy as np

    with wave.open(io.BytesIO(data), "rb") as source:
        hz, channels, width = source.getframerate(), source.getnchannels(), source.getsampwidth()
        raw = source.readframes(source.getnframes())
    if width != 2 or not raw:
        raise ValueError("声学分析需要非空的 16-bit PCM WAV")
    pcm = np.frombuffer(raw, dtype="<i2").reshape(-1, channels)[:, 0]
    amplitude = np.abs(pcm.astype(np.float64)) / 32768
    peak = float(amplitude.max())
    first = int(np.argmax(amplitude >= peak * .02))
    vowel = int(np.argmax(amplitude >= peak * .25))
    lo = min(len(pcm) - 1, vowel + math.floor(.12 * hz + .5))
    hi = min(len(pcm), lo + math.floor(.45 * hz + .5))
    rms = np.sqrt(np.mean(np.square(amplitude[lo:hi])))
    meta = [round(value, 3) for value in
            (first / hz, vowel / hz, max(.65, min(1.5, .26 / (rms or .26))))]

    if encode is None:
        return data, meta, peak
    if channels != 1:
        raise ValueError("人声压缩需要单声道源 WAV")
    if encode == "mp3":
        import lameenc

        encoder = lameenc.Encoder()
        encoder.set_in_sample_rate(hz)
        encoder.set_channels(1)
        encoder.set_bit_rate(96)
        encoder.set_quality(2)
        return encoder.encode(raw) + encoder.flush(), meta, peak

    from fractions import Fraction

    from scipy.signal import resample_poly

    ratio = Fraction(22050, hz)
    nonzero = np.flatnonzero(pcm)
    if nonzero.size:
        pcm = pcm[:nonzero[-1] + 1]
    downsampled = resample_poly(pcm.astype(np.float64), ratio.numerator, ratio.denominator)
    output = io.BytesIO()
    with wave.open(output, "wb") as target:
        target.setparams((1, 2, 22050, 0, "NONE", "not compressed"))
        target.writeframes(np.rint(downsampled).clip(-32768, 32767).astype("<i2").tobytes())
    return output.getvalue(), meta, peak


def write_pack(output: Path, audio_format: str, samples: dict[int, bytes],
               encode: str | None = None) -> None:
    metadata = {}
    peaks = {}
    if audio_format == "wav":
        prepared = {}
        for pitch, data in sorted(samples.items()):
            prepared[pitch], metadata[pitch], peak = prepare_wav(data, encode)
            if encode == "mp3":
                peaks[pitch] = round(peak, 6)
        samples = prepared
        audio_format = encode or audio_format
    entries = {
        pitch: b64encode(data).decode("ascii")
        for pitch, data in sorted(samples.items())
    }
    pack = {"format": audio_format, "entries": entries}
    if metadata:
        pack["meta"] = metadata
    if peaks:
        pack["peaks"] = peaks
    with TemporaryDirectory(dir=output.parent) as staging:
        temp = Path(staging) / output.name
        with temp.open("w", encoding="ascii") as stream:
            json.dump(pack, stream, separators=(",", ":"))
        temp.replace(output)
    print(f"{output.name}：{len(entries)} 音，{sum(map(len, samples.values()))} 字节音频")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="散装采样目录或旧版 .bin 包")
    parser.add_argument("format", nargs="?", choices=FORMATS, help="散装采样文件格式")
    parser.add_argument("--migrate", action="store_true", help="从旧版 .bin 包读取采样")
    parser.add_argument("--output", type=Path, help="指定目标 JSON 采样包")
    parser.add_argument("--encode", choices=FORMATS,
                        help="将人声 WAV 压缩为 96 kbps MP3 或 22.05 kHz WAV")
    args = parser.parse_args()
    try:
        source = args.source.resolve()
        if args.migrate:
            if source.suffix.lower() != ".bin" or args.format is not None:
                parser.error("--migrate 需要 .bin 文件，格式从包内读取")
            audio_format, samples = read_legacy_pack(source)
            output = source.with_suffix(".json")
        else:
            if args.format is None:
                parser.error("目录模式需要指定采样格式")
            audio_format = args.format
            samples = read_directory(source, audio_format)
            output = source.with_name(source.name + ".json")
        if args.encode and audio_format != "wav":
            parser.error("--encode 需要 WAV 源采样")
        write_pack(args.output or output, audio_format, samples, args.encode)
    except (ImportError, OSError, ValueError, wave.Error) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
