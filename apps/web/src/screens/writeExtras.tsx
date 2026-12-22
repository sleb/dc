// The writing screen's rarely read parts (LLD 7 section 7.2), in the lazy Sheets chunk so the entry carries neither their copy
// nor the prompt picker (section 10.1): the "Need ideas?" button with its example list, read after a tap, and the pre-pack game's notice.
import { useState } from "react";
import { h } from "../i18n/lazyCopy";
import { Button } from "../ui/kit";

// Keep focus on a row while a nearby control is pressed, so the list opening does not shift the button out from under the pointer.
const keepFocus = (e: { preventDefault(): void }): void => e.preventDefault();

export function WriteExamples({ onUse }: { onUse: (text: string) => void }) {
  const [examples, setExamples] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(false);
  const toggle = async () => {
    if (examples !== null) {
      setExamples(null);
      return;
    }
    setLoading(true);
    const { pickPrompts } = await import("../i18n/prompts");
    setExamples(pickPrompts());
    setLoading(false);
  };
  return (
    <>
      <Button look="ghost" disabled={loading} onMouseDown={keepFocus} onClick={() => void toggle()}>{h("write.examples")}</Button>
      {examples !== null && (
        <ul aria-label={h("write.examplesTitle")} className="flex flex-col gap-1">
          {examples.map((text) => (
            <li key={text}>
              <Button look="ghost" aria-label={h("write.useExample", { text })} onMouseDown={keepFocus} onClick={() => onUse(text)}>{text}</Button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** A game started before the card pack (5.13, #137) cannot be finished here; the host ends it. */
export const WriteLegacy = () => <p role="status">{h("write.legacy")}</p>;
