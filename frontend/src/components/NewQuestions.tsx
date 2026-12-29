import { useRef, useState } from "react";
import { useAuth } from "../contexts/AuthContext";
import { useIsMobile } from "../hooks/useIsMobile";
import { useRestockStatus, useUserProfile } from "../hooks/useServerState";
import { useI18n } from "../i18n";
import { questionsFor } from "../utils/tastes";
import { ModalShell } from "./ModalShell";
import { TasteQuestions } from "./Tastes";
import ui from "../theme/ui.module.css";

/**
 * The questions of the first run that came after somebody had signed up, put to
 * them once (owner's request, 29 Dec 2026). Closing it is an answer too: the
 * account remembers it, on every device. They stay in Settings, Preferences.
 */
export function NewQuestions() {
  const { userId } = useAuth();
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const { data: profile } = useUserProfile(userId);
  const { data: restock } = useRestockStatus(userId, true);
  const [closed, setClosed] = useState(false);
  const skip = useRef<HTMLButtonElement>(null);
  // One question at a time: RestockPrompt's goes first.
  if (closed || !profile || restock?.due !== false || questionsFor(profile).length === 0) return null;

  return (
    // Escape, the cross and a click beside it are all Skip: it keeps what was picked.
    <ModalShell ariaLabel={t("tastes.newTitle")} onClose={() => skip.current?.click()}>
      <div className={isMobile ? `${ui.dialog} ${ui.dialogFull}` : ui.dialog}>
        <TasteQuestions profile={profile} late={{ skip }} onDone={() => setClosed(true)} />
      </div>
    </ModalShell>
  );
}
