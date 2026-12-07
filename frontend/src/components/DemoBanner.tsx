import { useLayoutEffect, useRef } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useI18n } from "../i18n";

/** The banner's height, published so the frame starts below it: on a phone
 *  the text wraps to two or three lines depending on the language, so no
 *  fixed offset fits. Unset (0) whenever the banner is not shown. */
export const DEMO_BANNER_HEIGHT = "var(--demo-banner-h, 0px)";

export function DemoBanner() {
  const { isDemo } = useAuth();
  const { t } = useI18n();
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
    <div
      ref={ref}
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        boxSizing: "border-box",
        background: "#1565c0",
        color: "white",
        padding: "0.5rem 1rem",
        textAlign: "center",
        zIndex: 1000,
        fontSize: "0.875rem",
      }}
    >
      {t("demo.banner")}
    </div>
  );
}
