"""Local preview server with live reload.

Run:   python3 serve.py          (then open http://localhost:8000)
Stop:  Ctrl+C in the Terminal window

What it does:
- Serves this folder to your browser, like a tiny web host on your own Mac.
- Tells the browser never to cache, so a reload always gets your latest files.
- Adds a small "Reload" button to every page, and reloads the page by itself
  a moment after you save any file in this folder.

The live reload only exists while you use this server. The app files
themselves are unchanged, so the same files work on any real web host.
"""
import http.server
import json
import os
import sys
import webbrowser

PORT = next((int(a) for a in sys.argv[1:] if a.isdigit()), 8000)
ROOT = os.path.dirname(os.path.abspath(__file__))
SKIP = {".git", "raw", "__pycache__"}  # folders whose changes don't matter

# Injected before </body> of every HTML page this server sends.
SNIPPET = b"""
<div id="__dev" style="position:fixed;right:12px;bottom:12px;z-index:9999;display:flex;gap:8px;align-items:center;font:12px system-ui;color:#9ab;background:#0b1020cc;border:1px solid #334;border-radius:8px;padding:6px 8px">
  <span id="__devdot" title="Live reload" style="width:8px;height:8px;border-radius:50%;background:#4c8"></span>
  <label><input id="__devauto" type="checkbox" checked> Auto</label>
  <button onclick="location.reload()" style="font:inherit;cursor:pointer">Reload</button>
</div>
<script>
(() => {
  // Ask the server every second for the newest file time. If it changed, reload.
  let seen = null;
  const auto = document.getElementById("__devauto");
  const dot = document.getElementById("__devdot");
  auto.checked = localStorage.__devauto !== "off";
  auto.onchange = () => (localStorage.__devauto = auto.checked ? "on" : "off");
  setInterval(async () => {
    try {
      const { stamp } = await (await fetch("/__changes")).json();
      dot.style.background = "#4c8";
      if (seen !== null && stamp !== seen) {
        if (auto.checked) location.reload();
        else dot.style.background = "#fc4";  // yellow: new version waiting
      }
      seen = stamp;
    } catch { dot.style.background = "#e55"; }  // red: server stopped
  }, 1000);
})();
</script>
"""


def newest_change():
    stamp = 0.0
    for folder, dirs, files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in SKIP]
        for name in files:
            try:
                stamp = max(stamp, os.path.getmtime(os.path.join(folder, name)))
            except OSError:
                pass  # file vanished mid-scan, e.g. an editor's temp file
    return stamp


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        if self.path == "/__changes":
            return self.reply(json.dumps({"stamp": newest_change()}).encode(), "application/json")
        path = self.translate_path(self.path)
        if os.path.isdir(path):
            path = os.path.join(path, "index.html")
        if path.endswith(".html") and os.path.isfile(path):
            with open(path, "rb") as f:
                html = f.read()
            html = html.replace(b"</body>", SNIPPET + b"</body>", 1)
            return self.reply(html, "text/html; charset=utf-8")
        super().do_GET()

    def reply(self, body, kind):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass  # keep the Terminal quiet; the 1-second checks would flood it


if __name__ == "__main__":
    url = f"http://localhost:{PORT}"
    server = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"Serving {ROOT}\nOpen {url}  (Ctrl+C to stop)")
    if "--no-open" not in sys.argv:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
