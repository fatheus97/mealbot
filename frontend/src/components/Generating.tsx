import { useEffect, useId, useRef } from "react";
import { useIsMobile } from "../hooks/useIsMobile";
import { useI18n } from "../i18n";
import styles from "./Generating.module.css";

export interface AskedRow {
  label: string;
  value: string;
}

/**
 * The wait while a plan or a recipe is generated (boards P-Generating,
 * D-Generating): what is happening, a bar, and what was asked. No progress
 * stream exists, so the bar is a still mark, never a percentage.
 */
export function Generating({ title, explainer, rows, note }: {
  title: string;
  explainer: string;
  /** What was sent, so the user can check it while waiting. */
  rows: AskedRow[];
  /** What generating does not do yet, e.g. take food from the fridge. */
  note: string;
}) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const askedId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  // The Generate button that had the focus is hidden now; the heading takes
  // it, so the keyboard stays on the screen and a screen reader reads it.
  // Only from there: coming back to a wait through a mode tab keeps the focus
  // on the tab.
  useEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body || active.closest("[hidden]") !== null) {
      titleRef.current?.focus();
    }
  }, []);

  return (
    <div className={isMobile ? styles.wait : `${styles.wait} ${styles.wide}`}>
      <div role="status">
        <p className={styles.eyebrow}>{t("generating.eyebrow")}</p>
        <h3 ref={titleRef} tabIndex={-1} className={styles.title}>{title}</h3>
        <p className={styles.explainer}>{explainer}</p>
      </div>
      <div role="progressbar" aria-label={title} aria-valuetext={t("generating.inProgress")} className={styles.track}>
        <div className={styles.mark} />
      </div>
      <section aria-labelledby={askedId} className={styles.card}>
        <h4 id={askedId} className={styles.cardTitle}>{t("generating.asked")}</h4>
        <dl className={styles.list}>
          {rows.map((row) => (
            <div key={row.label} className={styles.row}>
              <dt className={styles.label}>{row.label}</dt>
              <dd className={styles.value}>{row.value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <p className={styles.note}>{note}</p>
    </div>
  );
}
