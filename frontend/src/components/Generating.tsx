import { useEffect, useId, useRef } from "react";
import { useIsMobile } from "../hooks/useIsMobile";
import { focusIfLost, useWaitFill } from "../hooks/useWait";
import { useI18n } from "../i18n";
import styles from "./Generating.module.css";

export interface AskedRow {
  label: string;
  value: string;
}

/**
 * The wait while a plan or a recipe is generated (boards P-Generating,
 * D-Generating): what is happening, a bar, and what was asked. The bar fills
 * with the clock (useWaitFill), not with real progress, so it claims no value
 * to a screen reader.
 */
export function Generating({ title, explainer, rows, note, startedAt, calls, done }: {
  title: string;
  explainer: string;
  /** What was sent, so the user can check it while waiting. */
  rows: AskedRow[];
  /** What generating does not do yet, e.g. take food from the fridge. */
  note: string;
  /** When the request went out (Date.now()), so a remount carries on. */
  startedAt: number;
  /** How many model calls the run waits for, one after another (planCalls). */
  calls: number;
  /** The answer is in: the bar fills up (useWaitScreen). */
  done: boolean;
}) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const askedId = useId();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const fill = useWaitFill(startedAt, calls, done);
  // The Generate button that had the focus is hidden now; the heading takes
  // it, so the keyboard stays on the screen and a screen reader reads it, at
  // the top of the page: left where the form was scrolled to Generate, a
  // phone showed the wait part way down. Only from there: coming back to a
  // wait through a mode tab keeps the focus on the tab, and a wait that comes
  // up on a screen the user has left takes neither the focus nor the page.
  useEffect(() => focusIfLost(titleRef.current, true), []);

  return (
    <div className={isMobile ? styles.wait : `${styles.wait} ${styles.wide}`}>
      <div role="status">
        <p className={styles.eyebrow}>{t("generating.eyebrow")}</p>
        <h3 ref={titleRef} tabIndex={-1} className={styles.title}>{title}</h3>
        <p className={styles.explainer}>{explainer}</p>
      </div>
      <div role="progressbar" aria-label={title} aria-valuetext={t("generating.inProgress")} className={styles.track}>
        <div className={done ? `${styles.fill} ${styles.done}` : styles.fill} style={{ width: `${fill}%` }} />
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
