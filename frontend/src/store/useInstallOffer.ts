import { create } from "zustand";

/** Chrome's own event, which TypeScript's DOM types do not have. */
export interface InstallOffer extends Event {
  prompt: () => Promise<{ outcome: "accepted" | "dismissed" }>;
}

/**
 * The browser's offer to put the app on the home screen. Only Chrome and its
 * relatives make one, and only while the app is not there yet; Safari and the
 * iPhone app never do. InstallApp shows it.
 */
export const useInstallOffer = create<{ offer: InstallOffer | null }>(() => ({ offer: null }));

/** Called before the first render: the event can come before any screen is up. */
export function catchInstallOffer(): void {
  window.addEventListener("beforeinstallprompt", (event) => {
    // Without this Chrome puts its own bar over the page, on any screen.
    event.preventDefault();
    useInstallOffer.setState({ offer: event as InstallOffer });
  });
  window.addEventListener("appinstalled", () => useInstallOffer.setState({ offer: null }));
}
