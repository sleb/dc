export const ROUTES = {
  home: "/",
  host: "/host",
  hostFinish: "/host/finish",
  game: (id: string) => `/g/${id}`,
  history: (id: string) => `/g/${id}/history`,
  hostConsole: (id: string) => `/g/${id}/host`,
  me: (id: string) => `/g/${id}/me`,
};
export function isSafeNext(_next: string | null | undefined): boolean {
  throw new Error("not implemented");
}
export function AppRoutes() {
  return null;
}
