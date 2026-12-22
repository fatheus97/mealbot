// The crash screen tells the server it was shown (backend app/api/crash_report.py),
// or a crash on somebody's phone would stay in that phone's console.

/** "app-C1x9.js:12:34567": the first place in our own script on the stack. */
const PLACE = /([\w.-]+\.(?:js|tsx?)):(\d+):(\d+)/;

/** Fire and forget: it never throws or rejects. The error's message is left out
 *  on purpose, it can quote what the person typed. */
export async function reportCrash(error: Error): Promise<void> {
  try {
    const path = window.location.pathname;
    await fetch("/api/crash-report", {
      method: "POST",
      keepalive: true,
      credentials: "omit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        error: /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "Error",
        at: PLACE.exec(error.stack ?? "")?.[0].slice(-100) ?? "",
        // An address with anything but our own screen names in it stays here.
        screen: /^\/[a-z/-]{0,59}$/.test(path) ? path : "/app",
      }),
    });
  } catch {
    // The person sees the crash screen either way.
  }
}
