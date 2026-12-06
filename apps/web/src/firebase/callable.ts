import { CALLABLES, CommandResponseLooseSchema, CONTRACT_V, LOOSE_RESPONSES, type CommandResponseLoose } from "@dc/contracts";
type Name = keyof typeof CALLABLES;
/** Distributes over a union request (`command`), which a plain `Omit` would merge into one shape. */
type WithoutV<T> = T extends unknown ? Omit<T, "v"> : never;
export type CallRequest<N extends Name> = WithoutV<(typeof CALLABLES)[N]["req"]["_zod"]["input"]>;
export type CallResponse<N extends Name> = N extends "command"
  ? CommandResponseLoose
  : N extends keyof typeof LOOSE_RESPONSES
    ? (typeof LOOSE_RESPONSES)[N]["_zod"]["output"]
    : (typeof CALLABLES)[N]["res"]["_zod"]["output"];

const responseSchema = (name: Name) =>
  name === "command" ? CommandResponseLooseSchema : name in LOOSE_RESPONSES ? LOOSE_RESPONSES[name as keyof typeof LOOSE_RESPONSES] : CALLABLES[name].res;

/** Transport failure or an unparseable response; `code` is the SDK's (`functions/...`) or `invalid_response`. */
export class CallError extends Error {
  constructor(readonly code: string, readonly details?: unknown) {
    super(code);
  }
}
export type CallDeps = { call(name: string, payload: unknown): Promise<unknown>; onVersion?(sv: unknown): void };

/**
 * The only transport to the callables (5.3's command client wraps it): adds `v`, validates the response, no retry.
 * `command` and the `LOOSE_RESPONSES` callables parse leniently (LLD 5 section 2.6); the others are still strict.
 */
export async function callCallable<N extends Name>(name: N, req: CallRequest<N>, deps: CallDeps): Promise<CallResponse<N>> {
  let data: unknown;
  try {
    data = await deps.call(name, { v: CONTRACT_V, ...req });
  } catch (e) {
    const err = e as { code?: unknown; details?: unknown };
    throw new CallError(typeof err.code === "string" ? err.code : "unknown", err.details);
  }
  const parsed = responseSchema(name).safeParse(data);
  if (!parsed.success) throw new CallError("invalid_response");
  deps.onVersion?.((parsed.data as { sv?: unknown }).sv);
  return parsed.data as CallResponse<N>;
}
