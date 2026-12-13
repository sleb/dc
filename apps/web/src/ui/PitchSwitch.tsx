// The host's pitch switch (LLD 7 sections 7.2 and 7.5), shared by the lobby and the console's LOBBY section. `variants` is
// replaced wholesale by `updateSettings` (LLD 5 section 2.4), so the patch is the current object with only `pitch` flipped.
import type { GameViewLoose } from "@dc/contracts";
import { useId } from "react";
import { t } from "../i18n/t";
import type { useSend } from "../screens/commandUi";

type Variants = Extract<GameViewLoose, { kind: "live" }>["settings"]["variants"];

export function PitchSwitch({ variants, disabled, send }: { variants: Variants; disabled: boolean; send: ReturnType<typeof useSend>["send"] }) {
  const hint = useId();
  const name = useId();
  return (
    <label className="flex min-h-11 items-center justify-between gap-3">
      <span className="flex flex-col">
        <span id={name}>{t("settings.pitch")}</span>
        <span id={hint} className="text-sm text-muted">{t("settings.pitchHint")}</span>
      </span>
      <input
        type="checkbox"
        className="size-6"
        checked={variants.pitch}
        disabled={disabled}
        aria-labelledby={name}
        aria-describedby={hint}
        onChange={(e) => void send("updateSettings", { patch: { variants: { ...variants, pitch: e.target.checked } } })}
      />
    </label>
  );
}
