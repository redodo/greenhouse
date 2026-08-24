// What a caught value has to say for itself.
//
// `catch (e)` binds `unknown`, which is the truth: JavaScript lets anything be
// thrown, and a `throw 'nope'` reaches the same handler an `Error` does. Every
// reader in this codebase wants one of the same two things out of it — the
// message to show, or the `code` that names which system call failed — so they
// ask here instead of each asserting its own shape.

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  return String((e as { message?: unknown })?.message ?? e);
}

// The `code` node puts on a system error (`ENOENT`, `EPIPE`, …), or null when
// what was thrown carries none.
export function errorCode(e: unknown): string | null {
  const code = (e as NodeJS.ErrnoException)?.code;
  return typeof code === 'string' ? code : null;
}
