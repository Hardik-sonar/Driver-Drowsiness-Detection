// Runs the web app's decision logic against scripted driving scenarios, without a browser.
// Usage: node tests/simulate_logic.mjs
// It loads the <script type="module"> from web/index.html, replaces browser-only parts with stubs,
// and feeds face measurements at 30 frames per second.
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "web", "index.html"), "utf8").replace(/\r\n/g, "\n");
let src = html.slice(html.indexOf('<script type="module">') + 22, html.lastIndexOf("</script>"));
src = src.replace(/^import .*vision_bundle\.mjs";$/m, "");
src = src.slice(0, src.indexOf("updateCarUi();\nrequestAnimationFrame(loop);"));
src = src.replace('function log(message, cls = "") {', 'function log(message, cls = "") { LOGS.push(message); return;');

const stub = `
const mk = () => ({ textContent: "", value: "", className: "", disabled: false, checked: true, children: [],
  prepend() {}, lastChild: { remove() {} }, addEventListener() {}, getContext: () => ({}), width: 0, height: 0, readyState: 0 });
const els = {};
globalThis.document = { getElementById: id => els[id] || (els[id] = mk()), createElement: () => mk(),
  querySelectorAll: () => [], addEventListener() {}, hidden: false };
globalThis.window = { addEventListener() {} };
globalThis.LOGS = [];
`;
const dir = mkdtempSync(join(tmpdir(), "ddd-"));
const file = join(dir, "app.mjs");
writeFileSync(file, stub + src + "\nexport const T = { state, cfg, baseline, events, update, carCommand };\n");
const { T } = await import(pathToFileURL(file).href);
const { state, cfg, baseline, update, carCommand } = T;

let t = 0;
const dt = 1 / 30;
const face = (ear, extra = {}) => ({ ready: true, face: true, closed: ear < cfg.threshold, boxes: [],
  m: { ear, yaw: 0.5, pitch: 0.6, mar: 0.2, ...extra } });
const noFace = () => ({ ready: true, face: false, closed: false, boxes: [], m: null });
function run(sec, frame) {
  for (let i = 0; i < sec / dt; i++) { t += dt; state.lastLoop = performance.now(); update(frame(), t); }
}
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) failed++; };

baseline.ear = 0.3; baseline.yaw = 0.5; baseline.pitch = 0.6; cfg.threshold = 0.23;
run(2, () => face(0.3)); check("alert driver: car drives", carCommand().motion === "F" && !state.alarm);
run(0.3, () => face(0.1)); run(1, () => face(0.3)); check("0.3 s blink is ignored", !state.alarm);
run(2.1, () => face(0.1)); check("eyes closed 2.1 s: stop + buzzer", state.alarm === "eyes closed" && carCommand().motion === "S" && carCommand().buzzer === "1");
run(0.5, () => face(0.3)); check("eyes open: car resumes", !state.alarm && carCommand().motion === "F");
run(2.1, noFace); check("face missing 2.1 s: stop", state.alarm === "driver not visible" && carCommand().motion === "S");
run(0.5, () => face(0.3)); check("face back: alarm cleared", !state.alarm);
run(2.1, () => face(0.3, { pitch: 0.8 })); check("head down 2.1 s: stop", state.alarm === "head down");
run(0.5, () => face(0.3));
run(3.2, () => face(0.3, { yaw: 0.75 })); check("looking away 3.2 s: drive + buzzer", !state.alarm && carCommand().motion === "F" && carCommand().buzzer === "1");
run(0.5, () => face(0.3)); check("looking back: buzzer off", carCommand().buzzer === "0");
for (let k = 0; k < 3; k++) { run(2, () => face(0.3, { mar: 0.8 })); run(3, () => face(0.3)); }
check("3 yawns: fatigue warning", state.fatigue && T.events.yawns.length === 3);
state.lastLoop = performance.now() - 2000; check("detection stalled: stop", carCommand().motion === "S");
state.lastLoop = performance.now(); state.ready = false; check("camera not ready: car held", carCommand().motion === "S" && carCommand().buzzer === "0");

console.log(failed ? `\n${failed} scenario(s) failed` : "\nAll scenarios passed");
process.exit(failed ? 1 : 0);
