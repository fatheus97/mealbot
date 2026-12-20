import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { getI18n } from "../i18n";
import ui from "../theme/ui.module.css";
import { reportCrash } from "../utils/crashReport";
import styles from "./ErrorBoundary.module.css";

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("ErrorBoundary caught:", error, info.componentStack);
    void reportCrash(error);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      const { t } = getI18n();
      return this.props.fallback ?? (
        <div className={styles.fallback}>
          <h2>{t("crash.title")}</h2>
          <p className={styles.text}>{t("crash.body")}</p>
          <button type="button" className={ui.primary} onClick={() => window.location.reload()}>
            {t("crash.reload")}
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
