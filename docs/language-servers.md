# Setting up a language server

Clicking an identifier anywhere code is shown (a diff, a file sheet, the codebase
browser) opens a **peek**: the symbol's definition on one side, its references on
the other. That answer comes from a real language server, and Greenhouse ships
none of them. It runs the one *your project* installs, in your project's own
container image, so a repo with no configuration gets no peek and says so.

Two files in your repo's `.greenhouse/` directory do it. Neither exists by
default:

1. **`.greenhouse/Containerfile`** installs the server into the image.
2. **`.greenhouse/lsp.json`** says which files it answers for, and how to launch
   it.

## A worked example: Python

```dockerfile
# .greenhouse/Containerfile
# Not a standalone Containerfile: Greenhouse prepends `FROM <its base image>`,
# so RUN / COPY / ENV / ARG / LABEL only. That base image is Debian bookworm
# with git, Node 22 + npm, python3, uv and a headless chromium, and no language
# servers at all.
RUN npm install -g pyright@1
```

```json
{
  "python": {
    "command": ["pyright-langserver", "--stdio"],
    "extensions": [".py", ".pyi"]
  }
}
```

Commit both, and a peek on a `.py` file works.

npm is the easy case because the base image already has it. A server that isn't
on npm needs whatever its own toolchain is installed in the same file: an
`apt-get install`, a `curl` of a prebuilt binary into `/usr/local/bin`, or the
language's own toolchain followed by its install command. Pin the version:
`command` is a CLI contract, and an unpinned server can take your peek out on a
major bump.

### `lsp.json` fields

An object keyed by a language id of your choosing. That key is only a label: two
languages served by the same binary are two entries.

| Field | |
| --- | --- |
| `command` | Required. Argv array. The server must speak LSP over **stdio**, and is launched with the repo root as its working directory. |
| `extensions` | The file suffixes this entry claims, e.g. `[".go"]`. An entry without them never matches anything. |
| `preopenFiles` | Optional, for a server that only knows about files it has been handed (`tsserver` is the one). `{"extensions": [...], "skipIfProjectFile": ["tsconfig.json"]}`: Greenhouse walks the tree and opens matching files before querying, unless one of the named project files is present and the server can find the tree itself. Servers that glob the workspace themselves (gopls, pyright, bash-language-server) want no `preopenFiles`. |

There is no `root`, `cwd` or `env` field, and unknown fields are ignored rather
than rejected.

## When your change takes effect

Both files are read from the **base branch tip**, never from a task's branch, so
an agent cannot widen its own sandbox mid-request. In practice: a request that
adds them does nothing for its own review, and the peek starts working once you
adopt or merge it.

The next peek after that picks up the new `Containerfile` and rebuilds the
project image, which takes minutes. The peek waits for it and shows you the
build: *"Building project image…"* with `podman build`'s output in a box in the
sheet, so you can watch it get there. It answers as soon as the build is done.

## For a repo you can't commit to

Someone else's repo, or your team's before it adopts Greenhouse, is never going
to carry a `.greenhouse/` directory. **Project settings → Local configuration**
holds your own copies of the same files under
`~/.greenhouse/projects/<id>/greenhouse/`. A local file replaces the committed
one whole (there is no merging), it is private to your install, and it is never
mounted into a container, so no agent can read or change it. It also applies
immediately, with no base branch to merge to first.

## When it doesn't work

- **"No language server for .x files"** in the peek. No `lsp.json` entry claims
  that extension. The peek itself walks you through both files here, and its
  *Have an agent set this up* button opens a pre-filled request to do it for you.
- **"No definition found"** with references listed anyway. The server answered,
  it just has no definition for that symbol. Some servers only resolve
  definitions for a subset of symbols (the CSS server does this for class
  selectors), and some cannot cross a file boundary at all.
- **The peek fails or hangs the first time and works afterwards.** A cold server
  indexes before it can answer. Greenhouse waits out the indexing phase for
  servers that report progress; one that indexes silently may need a retry. See
  [`design/lsp-reliability.md`](../design/lsp-reliability.md) for what was
  measured and fixed here.
- **The build fails.** `FROM`, `USER`, `ENTRYPOINT`, `CMD` and `ADD` are rejected
  in a project `Containerfile`, with the offending line number.
- **Nothing installed under `/workspace` survives.** The clone lives on a bind
  mount created when the container starts, so anything the image put at that path
  is shadowed at runtime. Install servers globally (`npm install -g`, `/usr/local/bin`)
  and point tools at fixed paths outside `/workspace` with `ENV`.

## More

This repo is self-hosting, so its own [`.greenhouse/`](../.greenhouse) is a
worked example with five servers in it, and the comments in that `Containerfile`
record why each one was picked and what it does and does not answer.
[`design/lsp-review-spike.md`](../design/lsp-review-spike.md) is the design
rationale: why the servers come from the project's image rather than from us.
