// Runs Athena Writer's built-in rules over a batch of texts inside JavaScriptCore.
// Usage: jsc bench/jsc_driver.js -- <rules.js> <input.json> [timingPasses]
// input.json: {"texts": [string, ...]}
// Prints one JSON line: {"issues": [[...], ...], "timing_ms": [pass totals]}
var rulesPath = arguments[0];
var inputPath = arguments[1];
var passes = parseInt(arguments[2] || '3', 10);
var globalThis = this; // older jsc builds lack globalThis; harmless otherwise
load(rulesPath);
var texts = JSON.parse(readFile(inputPath)).texts;
var out = [];
for (var i = 0; i < texts.length; i++) {
  var got = AthenaWriter.localCheck(texts[i]);
  out.push(got.map(function (x) {
    return [x.offset, x.length, (x.replacements || []).slice(0, 5), x.ruleId, x.type];
  }));
}
var timing = [];
for (var p = 0; p < passes; p++) {
  var t0 = preciseTime();
  for (var j = 0; j < texts.length; j++) AthenaWriter.localCheck(texts[j]);
  timing.push((preciseTime() - t0) * 1000);
}
print(JSON.stringify({ issues: out, timing_ms: timing }));
