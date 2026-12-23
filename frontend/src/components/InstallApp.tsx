import { useState } from "react";
import { INSTALL_LATER_KEY } from "../auth/sessionHints";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { usePlanList } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { useInstallOffer } from "../store/useInstallOffer";
import ui from "../theme/ui.module.css";

/**
 * On a phone, under Today: puts the app on the home screen, once there is a
 * plan to come back to. Under the plan, not over it, because the browser's
 * offer arrives late and would push the page down. One answer is enough: it
 * stays away until the next sign-in.
 */
export function InstallApp() {
  const { t } = useI18n();
  const { userId, isDemo } = useAuth();
  const isMobile = useIsMobile();
  const { data: plans } = usePlanList(userId);
  const offer = useInstallOffer((s) => s.offer);
  const [answered, setAnswered] = useState(() => window.localStorage.getItem(INSTALL_LATER_KEY) !== null);
  if (!offer || answered || !isMobile || isDemo || !plans?.length) return null;

  const answer = () => {
    setAnswered(true);
    try {
      window.localStorage.setItem(INSTALL_LATER_KEY, "true");
    } catch {
      // Storage full: the answer holds until the page is loaded again.
    }
  };
  return (
    <div className={`${ui.banner} ${ui.bannerPlain}`}>
      <span>{t("install.text")}</span>
      <span style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <button
          type="button"
          onClick={() => {
            // The browser asks once more. Whatever is chosen there is the answer;
            // an offer can be used once, and a refused call changes nothing.
            void offer.prompt().catch(() => undefined);
            useInstallOffer.setState({ offer: null });
            answer();
          }}
          className={`${ui.primary} ${ui.bannerAction}`}
        >
          {t("install.add")}
        </button>
        <button type="button" onClick={answer} className={`${ui.secondary} ${ui.bannerAction}`}>
          {t("install.later")}
        </button>
      </span>
    </div>
  );
}
