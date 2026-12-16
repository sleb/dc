// The one copy control (LLD 7 section 9.2): a stable accessible name, a visible label that flips to Copied or
// Couldn't copy, and one announcement through the active surface's LiveRegion (the route shell or an open dialog).
// The three labels share one grid cell, so the button's width does not change; inactive labels are invisible.
import { useEffect, useRef, useState } from "react";
import { useServices } from "../app/services";
import { h } from "../i18n/lazyCopy";
import { useAnnounce } from "./announce";
import { Button } from "./kit";

type CopyState = "idle" | "copied" | "failed";

export function CopyButton({ text, label, look = "ghost", className = "", revertAfterMs = 2000 }: {
  text: string;
  label: string;
  look?: "primary" | "ghost" | "danger";
  className?: string;
  revertAfterMs?: number;
}) {
  const services = useServices();
  const announce = useAnnounce();
  const [state, setState] = useState<CopyState>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const request = useRef(0);
  const mounted = useRef(true);

  const clear = () => {
    if (timer.current === null) return;
    clearTimeout(timer.current);
    timer.current = null;
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clear();
    };
  }, []);

  const copy = () => {
    const id = ++request.current;
    clear();
    setState("idle");
    void services.copy(text).then(
      () => {
        if (!mounted.current || id !== request.current) return;
        setState("copied");
        announce(h("copy.copied"));
        timer.current = setTimeout(() => {
          if (!mounted.current) return;
          timer.current = null;
          setState("idle");
        }, revertAfterMs);
      },
      () => {
        if (!mounted.current || id !== request.current) return;
        clear();
        setState("failed");
        announce(h("copy.failedAnnounce"));
      },
    );
  };

  return (
    <Button look={look} className={`grid ${className}`} aria-label={label} onClick={copy}>
      <span className={`col-start-1 row-start-1 ${state === "idle" ? "" : "invisible"}`}>{label}</span>
      <span className={`col-start-1 row-start-1 ${state === "copied" ? "" : "invisible"}`}>{h("copy.copied")}</span>
      <span className={`col-start-1 row-start-1 ${state === "failed" ? "" : "invisible"}`}>{h("copy.failed")}</span>
    </Button>
  );
}
