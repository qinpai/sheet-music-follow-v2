"""Build a clean UTF-8 zip with LF scripts and integrity manifest."""
import hashlib
import sys
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
files = [
    ".dockerignore", "LICENSE", "THIRD-PARTY-NOTICES.md", "README.md", "DEPLOY.md",
    "index.html", "audio.js", "keyboard.js", "player.js", "pitch.js", "quiz.js",
    "intonation.js", "scoring.js", "ranking.js", "sw.js", "bravura-subset.otf",
    "data/pieces.json", "data/notes.json", "data/keys.json",
    "samples/piano.json", "samples/jennifer.json", "server/ranking.cjs",
    "deploy/Dockerfile", "deploy/compose.yaml", "deploy/install.sh", "deploy/check.sh",
    "deploy/HANDOFF.md", "scripts/test-ranking.cjs", "scripts/test-ranking-browser.cjs",
    "scripts/test-regression-browser.cjs", "scripts/test-install.sh",
    "scripts/test-load-kit.cjs", "scripts/test-practice.cjs", "scripts/test-browser.cjs",
    "docs/solfege.md", "serve.py",
]
out = Path(sys.argv[1])
checks = []
with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as z:
    for name in files:
        data = (root/name).read_bytes()
        if not name.endswith(".otf"):
            data = data.replace(b"\r\n", b"\n")
        z.writestr(name, data)
        checks.append(hashlib.sha256(data).hexdigest()+"  "+name+"\n")
    z.writestr("SHA256SUMS", "".join(checks))
print(out, len(files), hashlib.sha256(out.read_bytes()).hexdigest())
