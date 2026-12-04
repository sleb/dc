/** `/host/finish?next=`: only a same-origin path (starts with `/`, not `//` or `/\`). */
export const isSafeNext = (next: string | null | undefined): boolean => {
  if (!next || !/^\/(?![/\\])/.test(next)) return false;
  // URL parsing drops tabs and newlines, so "/\t/host" resolves off-origin: check what it resolves to.
  const base = "https://same.invalid";
  return new URL(next, base).origin === base;
};
