import { useLayoutEffect, useRef } from "react";
import { inApp } from "../appstore/mealbotStore";
import { useAuth } from "../contexts/AuthContext";
import { useI18n } from "../i18n";
import { getStoredAttribution } from "../utils/attribution";
import styles from "./DemoBanner.module.css";

/** The banner's height, published so the frame starts below it: on a phone
 *  the text wraps to two or three lines depending on the language, so no
 *  fixed offset fits. Unset (0) whenever the banner is not shown. */
export const DEMO_BANNER_HEIGHT = "var(--demo-banner-h, 0px)";

/** The landing page with its sign-up form open. It gets the ad's tags from
 *  what this page captured on load: the address loses them on a phone as soon
 *  as another screen opens. */
function signUpUrl(locale: string): string {
  const params = new URLSearchParams({ register: "1" });
  for (const [name, value] of Object.entries(getStoredAttribution())) {
    if (name.startsWith("utm_")) params.set(name, value);
  }
  return `${locale === "cs" ? "/cs" : "/"}?${params}`;
}

export function DemoBanner() {
  const { isDemo, registrationEnabled } = useAuth();
  const { t, locale } = useI18n();
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty("--demo-banner-h", `${el.offsetHeight}px`);
    publish();
    // jsdom has no ResizeObserver; a real browser re-measures on wrap changes.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    observer?.observe(el);
    return () => {
      observer?.disconnect();
      root.style.removeProperty("--demo-banner-h");
    };
  }, [isDemo]);

  if (!isDemo) return null;

  return (
    <div ref={ref} className={styles.banner}>
      <span>{t("demo.banner")}</span>
      {/* A link, not a log-out: Back returns to the demo. Not in the iPhone
          app, where the landing page's web prices must not show. */}
      {registrationEnabled && !inApp() && (
        <a href={signUpUrl(locale)} className={styles.signUp}>{t("demo.signUp")}</a>
      )}
    </div>
  );
}
