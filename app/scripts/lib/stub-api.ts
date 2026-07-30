// The one `window.api` stub the capture harnesses share.
//
// The renderer only ever reaches the orchestrator through `window.api`, so a
// harness that mounts a real component only has to answer the handful of calls
// that component makes. Everything else resolves null, which is what keeps a
// harness from having to know the whole surface.
//
// The point of the type is the drift: a stub is a fixture like any other, and
// these had gone stale unnoticed (a peek stubbed with the pre-`status`
// `{supported: true}` LSP shape kept four screenshot scripts failing for
// weeks). `Partial<Window['api']>` means `bun run typecheck` reads each stubbed
// answer against the real signature, so the next such rename fails here instead
// of in a capture nobody ran.
export type StubApi = Partial<Window['api']>;

export function installStubApi(stub: StubApi): void {
  window.api = new Proxy(stub, {
    get(target, prop: string) {
      if (prop in target) return (target as Record<string, unknown>)[prop];
      return async () => null;
    },
  }) as Window['api'];
}
