import { CALLABLES } from "@dc/contracts";
type Name = keyof typeof CALLABLES;
export type CallRequest<N extends Name> = Omit<(typeof CALLABLES)[N]["req"]["_zod"]["input"], "v">;
export type CallResponse<N extends Name> = (typeof CALLABLES)[N]["res"]["_zod"]["output"];
export class CallError extends Error {
  constructor(readonly code: string, readonly details?: unknown) {
    super(code);
  }
}
export type CallDeps = { call(name: string, payload: unknown): Promise<unknown> };
export function callCallable<N extends Name>(_name: N, _req: CallRequest<N>, _deps: CallDeps): Promise<CallResponse<N>> {
  throw new Error("not implemented");
}
