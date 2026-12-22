import { beforeEach, describe, expect, test } from "bun:test";
import { act } from "@testing-library/react";
import { renderGame } from "../../test/game";
import { flush, snap } from "../../test/fakes/fakeGameDeps";
import { parsed, roundDoc } from "../../test/fixtures";
import { fakeServices, G } from "../../test/fakes/fakeServices";
import { resetSessions } from "../session/sessionStore";
import { GameBody } from "./Game";
import type { ViewDocLoose } from "@dc/contracts";

// #221 review 5011817221 (High): JudgeReveal is a lazy Sheets screen. React.lazy suspends on its first render even when the
// chunk is cached, so GameBody's confirm-bar measurement must rebind when the real screen mounts its sticky bar after the
// Loading fallback; otherwise scroll-padding-bottom and the result toast inset stay 0 for the whole judgeReveal visit.
beforeEach(resetSessions);

class FakeResizeObserver {
  static all: FakeResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;
  constructor(readonly cb: ResizeObserverCallback) { FakeResizeObserver.all.push(this); }
  observe(el: Element) { this.observed.push(el); }
  unobserve() {}
  disconnect() { this.disconnected = true; }
  fire() { this.cb([], this as unknown as ResizeObserver); }
}

describe("GameBody lazy confirm bar", () => {
  test("rebinds and measures JudgeReveal's confirm bar after the lazy screen resolves", async () => {
    const realResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    FakeResizeObserver.all = [];
    try {
      const v = await renderGame(<GameBody gameId={G} />, "judging__judge", { fake: fakeServices() });
      await v.settle();
      const bar = v.container.querySelector<HTMLElement>('[data-screen="judgeReveal"] [data-confirm-bar]')!;
      expect(bar).not.toBeNull();
      const observer = FakeResizeObserver.all.find((o) => o.observed.includes(bar));
      expect(observer, "the confirm bar is observed after the lazy screen mounts").toBeDefined();
      const h = window.innerHeight;
      bar.getBoundingClientRect = () => ({ top: h - 68, bottom: h, height: 68 }) as DOMRect;
      await act(async () => observer!.fire());
      expect(document.documentElement.style.scrollPaddingBottom).toBe("68px");
      // The result toast holds over judgeReveal too: its layer gets the same measured inset once a result is showing.
      const doc = parsed("judging__judge");
      const view = doc.view as Extract<NonNullable<ViewDocLoose["view"]>, { kind: "live" }>;
      await v.push({ ...doc, version: doc.version + 1, view: { ...view, version: view.version + 1, resolved: 1 } } as ViewDocLoose);
      await act(async () => (v.f.listener("rounds").next(snap(roundDoc(1))), flush()));
      const layer = v.container.querySelector<HTMLElement>("[data-result-layer]")!;
      expect(layer).not.toBeNull();
      expect(layer.style.getPropertyValue("--result-inset")).toBe("68px");
      v.unmount();
    } finally {
      globalThis.ResizeObserver = realResizeObserver;
    }
  });
});
