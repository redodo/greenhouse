# The orchestrator in TypeScript

![How a .ts source reaches the running server, and where tsc sits](./typescript-no-build-step.svg)

`orchestrator/` is TypeScript now: 96 files under `src/`, `bin/`, `test/` and
`scripts/`, checked by `npm run typecheck` under **full `strict`** and compiled
by nobody. This is the reasoning behind running it uncompiled, and behind the
types the strict pass produced.

## 1. Why there is no build step

Node 22.18 turned type stripping on by default. Handed a `.ts` file, node erases
the annotations in memory and runs what is left, which means a TypeScript
orchestrator can keep every property the JavaScript one had:

* the app still spawns a **source file**, `orchestrator/bin/server.ts`, so
  `app/src/main/orchestrator-client.ts` names the file a developer edits;
* `npm test` still points `node:test` at the same directory — it discovers
  `*.test.ts` without being told;
* `bin/demo.ts` is still `node bin/demo.ts`;
* there is no `dist/` to build before running, to rebuild after editing, to
  exclude from git, or to accidentally ship stale.

The alternative — `tsc` emitting a `dist/` the app spawns — buys nothing this
codebase wants and costs all four of those. It would also put a build between an
agent editing `orchestrator/src` in its container and anything observing the
result.

What this costs instead is an engine floor and a little startup time.

**The floor.** `package.json`'s `engines` moves from `>=22.5` (where
`node:sqlite` arrived) to `>=22.18` (where type stripping stopped needing a
flag). Both READMEs say so. The other place that floor has to hold is this
repo's own Live Revision, which runs the app — and therefore the server —
inside `node:22-slim`; that tag has resolved to something well past 22.18 since
mid-2025, so it needs no pin, but a build off a stale local copy of an older
`node:22-slim` would fail on the first annotation rather than on anything
that looks like a version problem.

**The time**, measured on this machine, median of seven runs each, comparing
`73a2fa0` against this branch:

| | before (`.js`) | after (`.ts`) |
|---|---|---|
| importing the whole `src/orchestrator` module graph | 39 ms | 84 ms |
| spawning `bin/server*` until it answers its first command | 71 ms | 111 ms |

So about **40 ms, once per app launch**, on a server that then lives for the
whole session. Nothing in a turn, a review or a peek pays it again.

## 2. What keeps "node runs it" true

Two `tsconfig.json` options are load-bearing rather than stylistic, because
node's stripper is not a compiler and will not rescue us from either mistake:

* **`erasableSyntaxOnly`** (TypeScript 5.8+) rejects the syntax node cannot
  erase — `enum`, `namespace` with runtime content, constructor parameter
  properties. Without it, a perfectly type-correct file can die at startup.
* **`verbatimModuleSyntax`** forces a type-only import to say `import type`.
  Nothing here rewrites imports, so a type imported as a value stays in the
  emitted code as a real import of a name that does not exist at runtime.

A third, `allowImportingTsExtensions`, is the visible consequence: every
relative specifier names the file node opens, so it reads `./git.ts`, not
`./git.js`. The one place still writing `.js` is
`sandbox/mcp-server/server.js`, which is the container image's program, runs
under the image's own node, and is out of scope here.

## 3. Why class fields are `declare`

TypeScript needs a class to declare the fields it assigns through `this`. The
obvious spelling changes runtime behaviour:

```ts
class A { plain: any; constructor() { this.plain = 1; } }
```

node strips the annotation and leaves `plain;`, which is a **class field
declaration** — it defines an own property, initialised to `undefined`, before
the constructor body runs. A field the constructor never assigns therefore
starts existing, and `Object.keys`, a spread and `JSON.stringify` all see it.

`declare plain: any;` emits nothing at all. Verified directly:

```
class A { plain: any;         declare decl: any;  constructor() { … } }
class B { never: any;         declare nope: any;  /* neither assigned */ }

Object.keys(new A()) → ['plain', 'decl']     // both assigned, both present
Object.keys(new B()) → ['never']             // `nope` correctly absent
```

So every field is declared with `declare`, which makes the whole of that pass
provably runtime-neutral, and each carries the type it really holds —
`db: Db`, `config: typeof defaultConfig`,
`liveSessions: Map<string, ClaudeSession>`, `phases: Map<string, …>`.

## 4. What `strict` cost, and where the types came from

Turning `strict` on over the whole tree opened **2,345 errors**. They fell into
a small number of families, and each family had one answer rather than 2,345:

| family | count | what closed it |
|---|---:|---|
| `noImplicitAny` on parameters and destructured options | 1,520 | signatures, written by hand or by rule (below) |
| a database row read as `any` | ~300 | `src/rows.ts` — one type per table |
| `strictNullChecks` on a value that really can be absent | ~530 | `requireTask`/`requireProject`, and nullable signatures where absence is real |
| implicitly-`any` locals | ~180 | element types on the collections tests accumulate into |
| `catch (e)` reads | 40 | `src/errors.ts` — `errorMessage` / `errorCode` |

**The row types are the load-bearing part.** `src/rows.ts` is one type per table
in `db.ts`'s SCHEMA, column for column, with the schema's own nullability and
literal unions where a column's comment enumerates its values (`Lifecycle`,
`RunState`, `ThreadStatus`, …). `openDb` answers a `Db` whose `prepare` is
generic in the row, so a query says what it selects —
`prepare<TaskRow>('SELECT * FROM task WHERE id=?')`, or
`prepare<Pick<TaskRow, 'id' | 'container'>>(…)` for a projection — and `get()`
admits `undefined`, which is the single most common way a caller here can be
wrong. The claim that a row really is that shape is asserted **once**, where the
handle is opened, rather than at each of the two hundred call sites.

Because nothing at run time can check that rows.ts still matches the schema,
`test/row-types.test.ts` does: it parses both files and fails when a column
exists in one and not the other.

**`requireTask` is the other lever.** `getTask` answers `TaskView | undefined`,
which is right — a request can be missing. But most callers in `orchestrator.ts`
had already established that it exists, a guard above having thrown, and
threading `| undefined` through each of those states nothing except that the
invariant was untyped. `requireTask` states it once and throws; 60-odd sites the
compiler pointed at now say which they are.

**Names, not `any`.** Where the compiler wanted a parameter type, the rule was
to write the name this codebase already has for that thing rather than reach for
`any`: `LspQueryResult`, `LspSource`, `ReviewSource`, `CodeSource`, `DiffFile`,
`CommitSummary`, `SearchHit`, `Signal` (a discriminated union over the MCP tool
names), `Account`, `PullRequest`, `Check`, `ActivityItem`, `EventPayload`,
`OutgoingFrame`. The Orchestrator's own command arguments are named too —
`NewTask`, `DraftPatch`, `NewComment`, `NewSideQuestion` — and `bin/server.ts`
now derives each command's argument type from the method it forwards to
(`Parameters<Orchestrator['createTask']>[0]`) rather than restating it, so that
table *is* the protocol's argument schema and cannot drift from the methods.

47 explicit `any` remain in `src/`'s 16,000 lines. They are where `any` is the
honest answer: a JSON payload from the wire before it is coerced, a `Promise`
whose value nothing reads, an options bag that is genuinely open. The API's own
verbs take `Record<string, unknown>` instead, because that client is not ours
and every verb has to coerce what it reads.

## 5. What the checker found

* Three imports nothing used: `execRepo` and `searchFilenames` in
  `orchestrator.ts`, dead since the code that used them was rewritten, and
  `ATTACHMENT_SCHEME`, orphaned when the widget table was dropped.
* Four bare `return;`s, across three methods that otherwise return a value,
  meant "this payload is rejected, there is no id". They now say
  `return undefined` where they mean it.
* `launchPreview` read `task.container` after every branch above it had either
  found the container running or brought it back. That is genuinely never null
  there, and saying so is a one-line assertion — but the first attempt at it
  called `ensureContainer` instead, which *creates* one, and the suite caught
  that immediately: a demo has nothing to serve from a fresh container.
* Several signatures were wider than the code: `commitChangelog` cannot have a
  previous head on a first push, `setFileViewed` is passed no hash when a mark is
  being cleared, `resolveCodebaseRev` is given no revision when the Codebase tab
  is on the working tree. Each of those now says so, and the callers that pass
  null typecheck instead of being cast around.
* Cross-checking `bin/server.ts`'s table against `app/src/preload/index.ts` —
  which is the app's own declaration of the same protocol — found one argument
  typed wrong (`answerClarification` takes the composed answer as one block of
  text, not a map of question id to answer) and eight commands typed too wide.
  `getReview`, `getDiff`, `readSourceFile`, `searchSource` and the rest resolve a
  *review*, so they take a `ReviewSource`; handing one the Codebase tab's tree
  used to be a runtime "unknown review source" and is now a compile error. Every
  field the two declarations share now agrees.

## 6. The CI check had to change

`.greenhouse/checks.yaml`'s "orchestrator parses" step ran `node --check` over
every `*.js`. `node --check` is **not** type-aware: handed a `.ts` file it
parses it as plain JavaScript and rejects the first annotation. It now hands
each source to `node:module`'s `stripTypeScriptTypes`, which is the same parser
node itself uses, and which throws on syntax it cannot strip. That keeps the
check inside the stock sandbox toolchain — `tsc` is a devDependency the sandbox
image has no reason to carry.
