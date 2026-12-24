// Runs global-night.js outside a browser, for test_global.py and check_global.py.
// pipeline/adapter.py joins ARGS, global-night.js and this file into one script and runs
// it with node or the engine built into macOS (jsc).
const inNode = typeof process !== "undefined" && process.versions && process.versions.node;
const text = path => inNode ? require("fs").readFileSync(path, "utf8") : readFile(path);
// jsc has no gzip, so adapter.py gives it unpacked copies (ARGS[2]). JSON is plain ASCII.
if (!inNode) globalThis.TextDecoder = class {
  decode(bytes) {
    let out = "";
    for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return out;
  }
};
let bytesRead;
globalThis.fetch = async url => {
  let body;
  try {
    if (inNode) body = require("fs").readFileSync(url);
    else {
      body = readFile(ARGS[2] + url.slice(ARGS[1].length), "binary");
    }
  } catch { return { ok: false, status: 404 }; }
  bytesRead.push(url);
  return { ok: true, status: 200, arrayBuffer: async () => body };
};
(async () => {
  for (const request of JSON.parse(text(ARGS[0]))) {
    bytesRead = [];
    let line;
    const clock = inNode ? () => performance.now() : () => preciseTime() * 1000;
    try {
      const from = clock();
      if (request.coverage) {
        const { counts, fireballs, ...grid } = await GlobalNight.coverage(request.coverage, { base: ARGS[1] });
        line = { coverage: { counts: Array.from(counts), fireballs: Array.from(fireballs), ...grid } };
        (inNode ? console.log : print)(JSON.stringify(line));
        continue;
      }
      const night = await GlobalNight.load(request, { base: ARGS[1] });
      line = { night, files: bytesRead, ms: clock() - from };
    } catch (error) {
      line = { code: error.code || String(error.stack || error), message: error.message, files: bytesRead };
    }
    (inNode ? console.log : print)(JSON.stringify(line));
  }
})();
