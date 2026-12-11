"""本地预览服务器（零依赖）。

为什么不用 `python3 -m http.server`：标准库的 handler 不支持 Range，
部分浏览器（尤其 Safari）拖动音频进度条会失败。这里补齐了 Range、
常用 MIME 与正确编码。

用法：
    python3 serve.py [端口]        # 默认 8000
"""

import gzip
import os
import re
import shutil
import sys
from email.utils import parsedate_to_datetime
from functools import lru_cache, partial
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

ROOT = os.path.dirname(os.path.abspath(__file__))
RANGE_RE = re.compile(r"bytes=(\d*)-(\d*)$")
GZIP_TYPES = {".html", ".js", ".json", ".otf", ".svg"}
IMMUTABLE = "public, max-age=31536000, immutable"


@lru_cache(maxsize=32)
def gzip_file(path, mtime_ns, size):
    with open(path, "rb") as file:
        return gzip.compress(file.read(), compresslevel=6, mtime=0)


def requested_range(header, size):
    match = RANGE_RE.fullmatch(header.strip())
    if not match or not any(match.groups()):
        return None
    start, end = match.groups()
    if not start:
        return max(size - int(end), 0), size - 1
    return int(start), min(int(end), size - 1) if end else size - 1


class Handler(SimpleHTTPRequestHandler):
    server_version = "SheetMusicFollow/2.0"
    protocol_version = "HTTP/1.1"

    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".json": "application/json",
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".otf": "font/otf",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".md": "text/markdown; charset=utf-8",
    }

    def do_GET(self):
        if not self.serve_file():
            super().do_GET()

    def do_HEAD(self):
        if not self.serve_file(head_only=True):
            super().do_HEAD()

    def accepts_gzip(self):
        for encoding in self.headers.get("Accept-Encoding", "").split(","):
            name, *params = encoding.lower().split(";")
            if name.strip() != "gzip":
                continue
            try:
                return all(float(p.split("=", 1)[1]) > 0 for p in params
                           if p.split("=", 1)[0].strip() == "q" and "=" in p)
            except ValueError:
                return False
        return False

    def serve_file(self, head_only=False):
        url = urlsplit(self.path)
        path = self.translate_path(self.path)
        if os.path.isdir(path) and url.path.endswith("/"):
            path = os.path.join(path, "index.html")
        if not os.path.isfile(path):
            return False
        try:
            file = open(path, "rb")
        except OSError:
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return True
        with file:
            return self.send_file(file, path, url.query, head_only)

    def send_file(self, file, path, query, head_only):
        info = os.fstat(file.fileno())
        size = info.st_size
        ext = os.path.splitext(path)[1].lower()
        rng = self.headers.get("Range")
        use_gzip = ext in GZIP_TYPES and not rng and self.accepts_gzip()
        etag = f'"{info.st_mtime_ns:x}-{size:x}{"-gzip" if use_gzip else ""}"'
        modified = self.date_time_string(info.st_mtime)
        conditions = self.headers.get("If-None-Match")
        unchanged = False
        if conditions is not None:
            unchanged = any(tag.strip().removeprefix("W/") in ("*", etag)
                            for tag in conditions.split(","))
        elif not rng and self.headers.get("If-Modified-Since"):
            try:
                since = parsedate_to_datetime(self.headers["If-Modified-Since"])
                unchanged = since.utcoffset() is not None and int(info.st_mtime) <= since.timestamp()
            except (TypeError, ValueError, OverflowError):
                pass

        if_range = self.headers.get("If-Range")
        span = requested_range(rng, size) if rng and if_range in (None, etag, modified) else None
        body = None
        status = HTTPStatus.OK
        if unchanged:
            status = HTTPStatus.NOT_MODIFIED
        elif span:
            start, end = span
            status = (HTTPStatus.PARTIAL_CONTENT if start <= end
                      else HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
        elif use_gzip:
            body = gzip_file(path, info.st_mtime_ns, size)

        self.send_response(status)
        self.send_header("ETag", etag)
        self.send_header("Last-Modified", modified)
        if ext in GZIP_TYPES:
            self.send_header("Vary", "Accept-Encoding")
        name = os.path.basename(path)
        if name in {"index.html", "sw.js"}:
            self.send_header("Cache-Control", "no-cache")
        elif (name in {"bravura.otf", "bravura-subset.otf"}
              or (ext == ".json" and os.path.dirname(path) == os.path.join(self.directory, "samples"))
              or (ext == ".js" and "v" in parse_qs(query, keep_blank_values=True))):
            self.send_header("Cache-Control", IMMUTABLE)

        if status == HTTPStatus.NOT_MODIFIED:
            self.end_headers()
            return True
        if status == HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE:
            self.send_header("Content-Range", f"bytes */{size}")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return True

        self.send_header("Content-Type", self.guess_type(path))
        if span:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            length = end - start + 1
        else:
            length = len(body) if body is not None else size
        if use_gzip:
            self.send_header("Content-Encoding", "gzip")
        else:
            self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        self.end_headers()
        if not head_only:
            if body is not None:
                self.wfile.write(body)
            elif span:
                file.seek(start)
                while length:
                    chunk = file.read(min(64 * 1024, length))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    length -= len(chunk)
            else:
                shutil.copyfileobj(file, self.wfile)
        return True


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    httpd = ThreadingHTTPServer(("127.0.0.1", port), partial(Handler, directory=ROOT))
    httpd.daemon_threads = True
    print("serving %s on http://127.0.0.1:%d" % (ROOT, port), flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
