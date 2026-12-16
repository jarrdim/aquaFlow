import { useEffect, useRef } from "react";

type TurnstileApi = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme: "light";
      size: "flexible";
      callback: (token: string) => void;
      "expired-callback": () => void;
      "error-callback": () => void;
    },
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let turnstileScript: Promise<TurnstileApi> | null = null;

function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (turnstileScript) return turnstileScript;
  turnstileScript = new Promise<TurnstileApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-samdamte-turnstile="true"]');
    const script = existing ?? document.createElement("script");
    const ready = () => window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile did not initialize"));
    script.addEventListener("load", ready, { once: true });
    script.addEventListener("error", () => reject(new Error("Turnstile could not be loaded")), { once: true });
    if (!existing) {
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.defer = true;
      script.dataset.samdamteTurnstile = "true";
      document.head.appendChild(script);
    }
  });
  return turnstileScript;
}

export function TurnstileWidget({
  siteKey,
  resetSignal,
  onToken,
  onUnavailable,
}: {
  siteKey: string;
  resetSignal: number;
  onToken: (token: string) => void;
  onUnavailable: (message: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef("");

  useEffect(() => {
    let cancelled = false;
    void loadTurnstile()
      .then((turnstile) => {
        if (cancelled || !containerRef.current) return;
        widgetIdRef.current = turnstile.render(containerRef.current, {
          sitekey: siteKey,
          theme: "light",
          size: "flexible",
          callback: onToken,
          "expired-callback": () => onToken(""),
          "error-callback": () => {
            onToken("");
            onUnavailable("Security verification could not be completed. Refresh and try again.");
          },
        });
      })
      .catch(() => onUnavailable("Security verification could not be loaded. Check your connection and try again."));
    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) window.turnstile.remove(widgetIdRef.current);
      widgetIdRef.current = "";
    };
  }, [siteKey, onToken, onUnavailable]);

  useEffect(() => {
    if (!resetSignal || !widgetIdRef.current || !window.turnstile) return;
    window.turnstile.reset(widgetIdRef.current);
    onToken("");
  }, [resetSignal, onToken]);

  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-1">
      <div ref={containerRef} className="min-h-[65px] w-full" aria-label="Cloudflare security verification" />
    </div>
  );
}
