// For the checks in this folder: talks to the app's page over the web view's debugging port and
// to the phone over adb. Node 24, no packages.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

export const APP = "com.trymealbot.app";
const adb = (...args) => execFileSync("adb", args, { maxBuffer: 1 << 28 });
export const shell = (command) => adb("shell", command).toString().trim();
/** 33 is Android 13, 34 is 14, 36 is 16. */
export const api = Number(shell("getprop ro.build.version.sdk"));

let failed = 0;
export function check(what, ok, got) {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok ? "" : `, got ${JSON.stringify(got)}`}`);
  if (!ok) failed++;
}

mkdirSync("shots", { recursive: true });
export const shot = (name) => writeFileSync(`shots/${name}.png`, adb("exec-out", "screencap", "-p"));

/** Runs an expression in the app's page, as if after a tap. */
export async function inPage(expression) {
  const pid = shell(`pidof ${APP}`);
  adb("forward", "tcp:9222", `localabstract:webview_devtools_remote_${pid}`);
  const targets = await (await fetch("http://127.0.0.1:9222/json")).json();
  const page = targets.find((t) => t.type === "page");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const answer = new Promise((resolve) => { socket.onmessage = (m) => resolve(JSON.parse(m.data)); });
  socket.send(JSON.stringify({
    id: 1, method: "Runtime.evaluate",
    params: { expression, returnByValue: true, awaitPromise: true, userGesture: true },
  }));
  const { result } = await answer;
  socket.close();
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}

/** Asks until the answer is right, at most 30 seconds. Returns the last answer. */
export async function until(expression, right) {
  let got;
  for (let i = 0; i < 30; i++) {
    try { got = await inPage(expression); } catch (e) { got = String(e); }
    if (right(got)) return got;
    await sleep(1000);
  }
  return got;
}
export const inFront = () => shell("dumpsys activity activities | grep -m1 ResumedActivity").includes(APP);
export const stop = () => shell(`am force-stop ${APP}`);
export const start = () => shell(`am start -W -n ${APP}/.MainActivity`);

/** What the window in front shows, for windows that are not ours. */
export const onScreen = () => shell("uiautomator dump /sdcard/screen.xml > /dev/null; cat /sdcard/screen.xml");

/** Taps what says so there. Of two the last: a heading comes before its row. */
export function tap(label) {
  const screen = onScreen();
  const node = screen.match(/<node [^>]*>/g)?.findLast((n) => n.toLowerCase().includes(` text="${label.toLowerCase()}"`));
  const [x1, y1, x2, y2] = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number) ?? [];
  if (x2) shell(`input tap ${(x1 + x2) / 2} ${(y1 + y2) / 2}`);
  else check(`a button that says ${label}`, false, screen.match(/ text="[^"]+"/g));
}

export function finish() {
  console.log(failed ? `${failed} failed` : "All ok");
  process.exit(failed ? 1 : 0);
}
