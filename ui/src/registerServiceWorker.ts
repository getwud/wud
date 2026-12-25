import { url } from "@/services/base";

export function registerServiceWorker(): void {
  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register(url("sw.js"))
        .then(() => {
          console.log("Service worker has been registered.");
        })
        .catch((error) => {
          console.error("Error during service worker registration:", error);
        });
    });
  }
}

registerServiceWorker();
