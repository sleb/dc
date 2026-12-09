// The shared copy control (LLD 7 section 9.2). Red placeholder: it copies but gives no feedback yet.
import { useServices } from "../app/services";
import { Button } from "./kit";

export function CopyButton({ text, label }: { text: string; label: string; revertAfterMs?: number }) {
  const services = useServices();
  return (
    <Button look="ghost" aria-label={label} onClick={() => void services.copy(text).catch(() => {})}>
      {label}
    </Button>
  );
}
