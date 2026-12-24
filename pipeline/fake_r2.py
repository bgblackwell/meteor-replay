"""A local stand-in for R2, for tests: its S3 side (signed) and its public side (CORS)."""
import hashlib
import http.server
import threading
from datetime import datetime, timezone
from urllib.parse import unquote

import r2


class FakeR2:
    def __init__(self, bucket="pilot", key_id="KEY", secret="SECRET"):
        self.objects, self.log, self.fail, self.lock = {}, [], [], threading.Lock()
        self.cors = True
        fake = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def answer(self, code, body=b"", headers=None):
                self.send_response(code)
                for name, value in (headers or {}).items():
                    self.send_header(name, value)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def handle_any(self):
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
                path = unquote(self.path)
                if "Authorization" not in self.headers:       # the public address
                    key = path[1:]
                    cors = {"Access-Control-Allow-Origin": "*"} if fake.cors and self.headers.get("Origin") else {}
                    if self.command != "GET":
                        return self.answer(401)
                    if key not in fake.objects:
                        return self.answer(404, headers=cors)
                    content, meta = fake.objects[key]
                    return self.answer(200, content, {**meta, **cors})
                key = path[len(bucket) + 2:]
                names = self.headers["Authorization"].split("SignedHeaders=")[1].split(",")[0].split(";")
                given = {n: self.headers[n] for n in names if n not in ("host", "x-amz-date", "x-amz-content-sha256")}
                now = datetime.strptime(self.headers["x-amz-date"], "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
                right = r2.signed(self.command, self.headers["Host"], path, given,
                                  hashlib.sha256(body).hexdigest(), key_id, secret, now)
                if right["Authorization"] != self.headers["Authorization"]:
                    return self.answer(403)
                with fake.lock:
                    fake.log.append((self.command, key))
                    if fake.fail and fake.fail[0] in (key, "*"):
                        fake.fail.pop(0)
                        return self.answer(503)
                    old = fake.objects.get(key)
                    etag = old and old[1]["ETag"]
                    if self.command == "GET":
                        return self.answer(200, *old) if old else self.answer(404)
                    if self.command == "DELETE":
                        fake.objects.pop(key, None)
                        return self.answer(204)
                    if (self.headers.get("If-Match") not in (None, etag)
                            or self.headers.get("If-None-Match") == "*" and old):
                        return self.answer(412)
                    meta = {"ETag": f'"{hashlib.md5(body).hexdigest()}"', "Content-Type": self.headers["Content-Type"],
                            "Cache-Control": self.headers["Cache-Control"]}
                    fake.objects[key] = body, meta
                    self.answer(200, headers={"ETag": meta["ETag"]})

            do_GET = do_PUT = do_DELETE = do_HEAD = do_OPTIONS = handle_any

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.bucket = r2.Bucket(self.url, bucket, key_id, secret, pause=0)

    def close(self):
        self.server.shutdown()
        self.server.server_close()
