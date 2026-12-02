import { CALLABLES, CONTRACT_V } from "@dc/contracts";
type Name = keyof typeof CALLABLES;
export type CallRequest<N extends Name> = Omit<(typeof CALLABLES)[N]["req"]["_zod"]["input"], "v">;
export type CallResponse<N extends Name> = (typeof CALLABLES)[N]["res"]["_zod"]["output"];

/** Transport failure or an unparseable response; `code` is the SDK's (`functions/...`) or `invalid_response`. */
export class CallError extends Error {
  constructor(readonly code: string, readonly details?: unknown) {
    super(code);
  }
}
export type CallDeps = { call(name: string, payload: unknown): Promise<unknown> };

/** The only transport to the callables (5.3's command client wraps it): adds `v`, validates the response, no retry. */
export async function callCallable<N extends Name>(name: N, req: CallRequest<N>, deps: CallDeps): Promise<CallResponse<N>> {
  let data: unknown;
  try {
    data = await deps.call(name, { v: CONTRACT_V, ...req });
  } catch (e) {
    const err = e as { code?: unknown; details?: unknown };
    throw new CallError(typeof err.code === "string" ? err.code : "unknown", err.details);
  }
  const parsed = CALLABLES[name].res.safeParse(data);
  if (!parsed.success) throw new CallError("invalid_response");
  return parsed.data as CallResponse<N>;
}
