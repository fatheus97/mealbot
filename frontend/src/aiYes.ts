import { inApp } from "./appstore/mealbotStore";
import { getI18n } from "./i18n";

type Asker = (reply: (yes: boolean) => void) => void;

let asker: Asker | null = null;
let pending: Promise<boolean> | null = null;

/** AskBeforeAi answers here, at once after a yes, otherwise by asking the person. */
export function answerAiRequests(ask: Asker): () => void {
  asker = ask;
  return () => {
    if (asker === ask) asker = null;
  };
}

/**
 * In the phone apps: goes on once the person allows the use of AI, throws when they do not.
 * First thing in every request whose content reaches Google, OpenAI or Anthropic (App Review
 * Guideline 5.1.2(i)): a plan, new meals in a plan, a recipe, a scan, feedback. A new one of
 * those has to call it too. A browser goes straight on: the privacy policy covers it there.
 */
export async function allowAi(): Promise<void> {
  if (!inApp()) return;
  pending ??= new Promise<boolean>((reply) => (asker ? asker(reply) : reply(false))).finally(() => {
    pending = null;
  });
  if (!(await pending)) throw new Error(getI18n().t("aiAsk.declined"));
}
