#!/usr/bin/env node
'use strict';
/*
 * greenhouse-agent — the MCP server every task's Claude Code talks to.
 *
 * Dependency-free MCP stdio server implementing the tools of
 * design/mcp-contract.md §4. Every tool call appends one JSON line to the signal
 * channel (SIGNAL_FILE); terminal tools return { end_turn: true }. The
 * orchestrator snapshots this directory and bind-mounts it read-only at
 * /opt/greenhouse-agent (orchestrator.ts's mcpServerDir), and it also runs
 * standalone with no container at all, which is what scripts/test-mcp.sh and
 * scripts/demo.sh do. Protocol: newline-delimited JSON-RPC 2.0 over stdio.
 */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const zlib = require('zlib'); // a live demo's archive is a tar, usually gzipped

const SIGNAL_FILE =
  process.env.SIGNAL_FILE || '/workspace/repo/.agent/signals.jsonl';
const TASK_ID = process.env.TASK_ID || 'unknown-task';
// A neutral variable read first so both CLIs stamp the same signal envelope;
// GREENHOUSE_SESSION_ID is what the orchestrator sets (Codex hands an MCP server
// only its configured env, codex-config.ts), with Claude Code's own
// CLAUDE_SESSION_ID as the fallback and TASK_ID as the last resort.
const SESSION_ID = process.env.GREENHOUSE_SESSION_ID || process.env.CLAUDE_SESSION_ID || TASK_ID;
const PROTOCOL_VERSION = '2024-11-05';

// --- which turn is running (mcp-contract.md §3) -----------------------------
// This process is long-lived — spawned once with the `claude` process and
// driven across every turn of the task — so env can't tell it what the CURRENT
// turn is. The orchestrator writes that next to the signal channel before each
// turn instead, and this reads it per tool call.
//
// It exists because turn kinds have *different* terminal tools, and asking the
// agent nicely in the prompt is not a guarantee: a `side_question` turn answers
// a reviewer's question and must not be able to submit the branch for review or
// park the task on a clarification, and conversely a work turn has no open
// question to answer. Rejecting the call here (rather than letting the host
// quietly drop the signal) is what makes it self-correcting: the agent gets a
// normal tool error naming the tool it should have used and fixes it inside the
// same turn — the same early-feedback reasoning as the attachment checks below.
const TURN_FILE = path.join(path.dirname(SIGNAL_FILE), 'turn.json');

function currentTurnReason() {
  try {
    const reason = JSON.parse(fs.readFileSync(TURN_FILE, 'utf8')).reason;
    return typeof reason === 'string' && reason ? reason : null;
  } catch {
    return null; // no file / unreadable: an orchestrator that doesn't write it → no gating
  }
}

// Terminal tool per turn kind. Only enforced when the turn kind is actually
// known — an unknown one restricts nothing.
const SIDE_QUESTION_ONLY = 'answer_side_question';
const NOT_DURING_SIDE_QUESTION = new Set(['ask_human', 'submit_for_review']);

function checkToolAllowedInTurn(name) {
  const reason = currentTurnReason();
  if (!reason) return;
  if (reason === 'side_question' && NOT_DURING_SIDE_QUESTION.has(name)) {
    throw {
      code: -32602,
      message:
        `${name} is not available during a side question: this turn answers the human's question ` +
        `about a piece of code, it is not part of the review round and must not touch the branch ` +
        `or the task's state. Reply with ${SIDE_QUESTION_ONLY} instead — that is what ends this ` +
        `turn. If answering surfaced work worth doing, say so in the answer (or suggest_task it).`,
    };
  }
  if (reason !== 'side_question' && name === SIDE_QUESTION_ONLY) {
    throw {
      code: -32602,
      message:
        `${SIDE_QUESTION_ONLY} is only available on a side-question turn (this one is "${reason}"), ` +
        `and there is no open question to answer. End this turn with submit_for_review or ask_human.`,
    };
  }
}

let seq = 0;

// --- image attachment pre-validation (mcp-contract.md §7) -------------------
// An agent attaches an image by saving it to a file and referencing it with a
// plain Markdown image at its **absolute** container path (e.g.
// `![shot](/workspace/repo/.agent/shot.png)` or `/tmp/shot.png`). At signal time
// the host copies each referenced file out of the container. This server runs
// in-container, so it can pre-check every referenced file EXISTS before writing
// the signal — a missing file, a non-absolute path, or a leftover
// data:/sandbox-file:/attachment: reference all come back as a normal tool error
// the agent fixes and retries within the same turn, instead of landing as a
// broken image the human only discovers later.
const ATTACHMENT_EXT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};
const ATTACHMENT_MAX_BYTES = 15 * 1024 * 1024;
const REPO_ROOT = path.resolve(path.dirname(SIGNAL_FILE), '..');

// An audio/video clip is the fourth thing a free-text field can carry, and it
// behaves like a screenshot rather than like a doc: copied out of the container,
// so it may sit anywhere (`/tmp` included) and needs no commit. Referenced
// either as a Markdown image or as a plain Markdown link — the extension is what
// says it's media, and the review plays it with a real player either way.
const MEDIA_SRC_RE = /\.(webm|mp3|wav)$/i;

// A terminal recording (an asciicast written by `asciinema rec`, which is
// installed in the sandbox image) is the fifth, and behaves like a clip: copied
// out, referenced either way, played in the review — the review replays it
// through a terminal emulator rather than a media element, which is also why its
// ceiling is smaller than a clip's.
const CAST_SRC_RE = /\.cast$/i;
const CAST_MAX_BYTES = 2 * 1024 * 1024;

// Widget demos (design/widget-demos-spike.md, and design/widget-attachment-spike.md
// for why this is an attachment rather than a tool). The width is the measured
// inner width of a conversation card, and it is the number an agent actually
// needs before it lays anything out — so it's stated with the rest of the
// attachment mechanics on the submit_for_review tool, which every other
// attaching field points at, rather than left to be discovered by clipping.
// Height is clamped host-side to the same range (attachments.ts), and the size
// ceiling matches attachments.ts's widget bucket: a bundle is parsed and run
// on render, not streamed on demand. test/display-facts.test.ts holds this
// file, attachments.ts, WidgetCard.tsx and the conversation column's
// stylesheet to the same numbers.
const WIDGET_WIDTH_PX = 828;
const WIDGET_HEIGHT_MIN = 180;
const WIDGET_HEIGHT_MAX = 420;
const WIDGET_HEIGHT_DEFAULT = 300;
const WIDGET_MAX_MB = 2;
const WIDGET_MAX_BYTES = WIDGET_MAX_MB * 1024 * 1024;

// A **live demo** (design/live-preview.md), the other kind whose scheme the agent
// writes, and for the same reason a widget's is written: an archive's extension
// says how its bytes are packed, never what to do with them.
//
//   ![The new inbox](demo:/tmp/inbox.tar.gz?path=/inbox)
//
// The archive is a **tar** (gzipped or not) carrying its own Containerfile, which
// Greenhouse builds and serves on one port when the human presses Launch. That
// is what makes a demo outlive its container: a command needs this container to
// still exist, and it is destroyed the moment the request is integrated.
//
// It is checked here by its magic bytes rather than by its name, so the filename
// is the agent's business. `?path=` is the one thing the reference may say about
// how it opens.
const DEMO_REF_RE = /^demo:/i;
// The archive formats an agent reaches for that the image builder cannot take as
// a build context, named so the error can say so instead of failing at launch.
const DEMO_WRONG_FORMAT_RE = /\.(zip|7z|rar|bz2|xz|zst)$/i;
const DEMO_MAX_MB = 15;
const DEMO_MAX_BYTES = DEMO_MAX_MB * 1024 * 1024;
const GZIP_MAGIC = [0x1f, 0x8b];
const TAR_MAGIC_OFF = 257;

// The full attachment mechanics, stated ONCE, on submit_for_review (the tool
// artifacts most often land on); every other free-text field points there with
// ATTACH_LIKE_REPLY below. One statement instead of six because the whole TOOLS
// array reaches the model in a single tools/list reply, where a cross-reference
// is readable at the same moment: the wording cannot drift between fields, and
// the list stops paying ~500 words five extra times per session. The detail that
// keeps costing agents work when it goes missing: **`.svg` is a first-class
// attachment type**, so a diagram or any other vector artwork is attached as the
// SVG file itself. Every field used to name only `.png`, which read as "raster
// only" and had agents rendering an SVG they already had through a browser just
// to attach a screenshot of it.
//
// Where on the tool depends on the CLI asking (toolsFor), because each CLI
// shortens a different part of a tool and this note is over both limits:
//
//  - Codex runs MCP tools in code mode: it renders each one as a TypeScript
//    declaration for its `exec` sandbox, writing every property description as
//    a `//` comment above the field, and it drops the comments from any
//    declaration that comes out too large (about 4,900 characters of property
//    text, measured on codex-cli 0.153.4). Its tool descriptions are never
//    truncated, so for Codex the note is on the tool description.
//  - Claude Code cuts every MCP tool description at 2,048 characters and
//    appends "… [truncated]" (measured on 2.1.220 through 2.1.287 by capturing
//    the request it posts), while passing property descriptions through
//    unchanged. On the tool description a Claude task read the note up to the
//    terminal recordings and never saw widgets, live demos or doc links, so for
//    Claude Code the note is on the `reply` property.
//
// test/mcp-server.test.ts holds each shape to its CLI's limit.
const IMAGE_ATTACH_NOTE =
  'The `reply` may include an image as a plain Markdown image pointing at an absolute path to a file in ' +
  'your container — `![state](/workspace/repo/.agent/state.png)` or `![state](/tmp/state.png)`; ' +
  'the orchestrator copies it out as an attachment. `png`, `jpg`, `gif` (animated gifs play), ' +
  '`webp` and `svg` are all supported: attach a diagram or other vector artwork as the `.svg` ' +
  'file itself — do NOT rasterize it to PNG, the SVG renders directly in the review and stays ' +
  'sharp when the human zooms in. To hand the human a diagram they can *edit and send back* ' +
  '(a system design you are working out together), save an Excalidraw scene instead and link ' +
  'it as a plain Markdown link at its absolute container path — ' +
  '`[system.excalidraw](/tmp/system.excalidraw)`; it opens in a real editor in the review. ' +
  'A **sound or a video** rides along the same way — `![demo](/tmp/demo.webm)` for video, ' +
  '`![clip](/tmp/clip.mp3)` or `.wav` for audio (a plain Markdown link to the same file works ' +
  'too) — and plays inline in the review with a real player, so a flow worth hearing or ' +
  'watching does not have to become a gif. For a **terminal** demo, record the session ' +
  'instead of filming it: `asciinema rec /tmp/demo.cast -c "<command>"` (installed in your ' +
  'container) and attach the `.cast` the same way, `![demo](/tmp/demo.cast)` — the review ' +
  'replays it as real text at any size, which beats a gif of a terminal on both sharpness ' +
  'and size. For an **interactive** demo small enough to live in a comment (a component, a ' +
  'control, a palette, anything that is really one page), build ONE self-contained HTML file ' +
  '(inline CSS + JS, no external requests) and attach it as a **widget**: the same Markdown ' +
  'image, with the `widget:` scheme on the path — `![Sound palette](widget:/tmp/widget.html)`. ' +
  'It is framed as a live demo exactly where you wrote it, so you can keep writing after it; ' +
  'nothing is launched and nothing has to be running, and it still works after the request is ' +
  `adopted. Its box is about ${WIDGET_WIDTH_PX} CSS pixels wide — the conversation column, ` +
  'never more and less in a narrow window, so let your layout reflow rather than pinning it — ' +
  `and ${WIDGET_HEIGHT_DEFAULT} tall unless you ask otherwise with ` +
  `\`?height=\` (${WIDGET_HEIGHT_MIN}-${WIDGET_HEIGHT_MAX}), e.g. ` +
  '`![Sound palette](widget:/tmp/widget.html?height=380)`. Give it the room its content needs. ' +
  'It is a box in a comment, not a screen: it is never fullscreened and cannot ask to be, so ' +
  'lay it out for that (one control cluster, one result area, no sidebars, no app chrome), and ' +
  'check it by screenshotting the bundle at exactly that width and height, since you otherwise ' +
  'cannot see what gets clipped. That screenshot is for your own eyes: do NOT attach it as ' +
  'well, since the human can already use the real widget and a still beside it only invites a ' +
  'click that does nothing. If it genuinely does not fit, attach a live demo (the demo: scheme, ' +
  'below) rather than adding scrollbars. A widget runs sandboxed with NO network of any kind and no access to Greenhouse, ' +
  'so inline every asset or use a data: URI; it inherits none of the app\'s styling either, so ' +
  'ship your own — the frame URL carries `?theme=light|dark` (the human\'s current mode) if you ' +
  'want to match it. For the interactive case a widget cannot hold — a real backend, a ' +
  'database, a build, a whole UI — attach a **live demo** instead: a tar archive carrying its ' +
  'own Containerfile and whatever that copies in, referenced with the `demo:` scheme, ' +
  '`![The new inbox](demo:/tmp/demo.tar.gz)`. Build it with ' +
  '`tar czf /tmp/demo.tar.gz Containerfile <the files it copies in>`; the Containerfile is ' +
  'standalone (its own FROM, its own CMD) and its CMD must serve `$DEMO_PORT` bound to ' +
  '`0.0.0.0` (a localhost bind is unreachable). The human presses Launch and Greenhouse builds ' +
  'and runs it, so nothing needs to be running when you attach it and it still works long ' +
  'after this request has been adopted and your container is gone. Let the Containerfile fetch ' +
  'its dependencies at build time rather than carrying them: the archive is normally a few ' +
  `kilobytes and the ceiling is ${DEMO_MAX_MB} MB. Put a \`poster.png\` (or .jpg/.webp/.svg) in ` +
  'the archive root and it becomes the picture on the card, shown before the first build and ' +
  'if a build ever fails. Add `?path=/inbox` to open somewhere other than `/`. ' +
  'The `reply` may also reference a Markdown doc the same way, as a plain Markdown *link* to a ' +
  '.md file **in the repo** — normally one you just committed on the branch — by its ' +
  'repo-relative path, `[Design notes](design/notes.md)`: it renders as a link the human clicks ' +
  'to read the doc in a side sheet (headed by that path). Append a heading\'s GitHub-style ' +
  'slug, `design/notes.md#results`, to open the sheet at that heading. That is for material ' +
  'that stands alone (a design write-up, a plan, benchmark tables); what the human needs ' +
  'while reading the ' +
  'conversation, like options you are laying out or what an attached widget shows, belongs in ' +
  'the reply itself, not behind a link. A doc outside the checkout (e.g. /tmp) is rejected — the ' +
  'human has to be able to find the same file in the diff.';

// What every other free-text field says in place of the note above, which is on
// submit_for_review (its description or its `reply`, depending on the CLI).
const ATTACH_LIKE_REPLY =
  'Free-text: images, clips, terminal recordings, Excalidraw scenes, widget demos and live ' +
  'demos all attach here exactly as described on the `submit_for_review` tool (a plain ' +
  'Markdown image or link at an absolute container path).';

// A Markdown *document* reference travels differently from an image: the host
// never copies it out — it reads the file live from the commit the agent's
// clone is at when the signal lands (attachments.ts's extractLinkRefs), which
// is what lets the human's side sheet offer a revision selector. So the link
// must be a plain Markdown link to a `.md` file **in the repo** —
// `[Design notes](design/notes.md)`, normally a doc just committed on the
// branch — and may NOT live outside the checkout (no `/tmp`): besides letting
// the human find the same file in the diff, only a repo path can be read back
// by commit later. Pre-validated here for the same early-feedback reason
// images are, though the file still needs to actually be *committed* by the
// time the signal is processed — a reference to an uncommitted file passes
// this check (which only looks at the working tree) but comes back as a doc
// reference error from extractLinkRefs.
const DOC_MAX_BYTES = 2 * 1024 * 1024;
const DOC_SRC_RE = /\.(md|markdown)$/i;

// An Excalidraw **drawing** (design/excalidraw-spike.md) is the third thing a
// Markdown link in a free-text field can point at, and it behaves like a
// screenshot rather than like a doc: the host copies the file out of the
// container, so it may sit anywhere (`/tmp` included) and needs no commit —
// the human opens it in an editor, changes it and sends a new version back.
const DRAWING_SRC_RE = /\.excalidraw$/i;

// A **widget bundle** (design/widget-attachment-spike.md): one self-contained
// HTML file, written as a Markdown *image* like every other artifact, and the
// only kind whose scheme the agent writes rather than only reading it back:
//
//   ![Sound palette](widget:/tmp/bundle.html)
//   ![Sound palette](widget:/tmp/bundle.html?height=320)
//
// The scheme is required because `.html` is a general type in a way
// `.excalidraw` and `.cast` are not: several future things could take one as
// input, and the reference has to say which. It is the same word the host
// writes into the stored URL's bucket (`attachment://widget/<uuid>.html`), so
// what the agent writes and what Greenhouse stores name the same kind.
//
// `?height=` is the one dimension a widget gets a say in. It rides in the query
// because the height must reach the renderer on the URL either way: a widget is
// a reference in a message body, with no row of its own to carry a number, and
// the frame cannot measure its own content (a sandboxed opaque-origin document
// exposes no size, and postMessage is deliberately not listened for).
const WIDGET_REF_RE = /^widget:/i;
// The bundle's own extension, checked after the scheme is stripped. `.htm` too,
// because a build that wrote one is not making the mistake this guards against.
const WIDGET_FILE_RE = /\.html?$/i;


// Split `widget:<path>[?height=N]` into the file and whatever the query said
// about the height, unparsed, so a caller can tell "absent" from "not a number".
//
// Parsed as the URI it is rather than by cutting the string at the first `?`,
// which is what keeps one spelling meaning one thing. `widget:/tmp/x.html` has
// no authority and the path `/tmp/x.html`; so does `widget:///tmp/x.html`, the
// empty-authority spelling. But `widget://tmp/x.html` means the *host* `tmp` and
// the path `/x.html`, so it is reported (`host` set) and refused with a hint
// rather than quietly read as the file the agent probably meant. A parser also
// gets the two details string-cutting gets wrong: a `#fragment` does not end up
// in the filename, and a percent-escape decodes.
//
// `null` for anything that will not parse at all, which the caller turns into a
// tool error rather than guessing at.
function parseWidgetRef(src) {
  let u;
  try {
    u = new URL(String(src));
  } catch {
    return null;
  }
  let file = u.pathname;
  try {
    file = decodeURIComponent(file);
  } catch {
    /* a malformed escape: keep the raw path, which then fails the exists check */
  }
  return { file, host: u.host, height: u.searchParams.get('height') };
}

// The same split for `demo:<path>[?path=/x]`, and the same reasons: one spelling
// means one thing, a fragment stays out of the filename, a percent-escape
// decodes.
function parseDemoRef(src) {
  let u;
  try {
    u = new URL(String(src));
  } catch {
    return null;
  }
  let file = u.pathname;
  try {
    file = decodeURIComponent(file);
  } catch {
    /* a malformed escape: keep the raw path, which then fails the exists check */
  }
  return { file, host: u.host, path: u.searchParams.get('path') };
}

// A Markdown image `![alt](src ...)` — captures the src (the first token, or a
// `<...>`-wrapped one), tolerating an optional title after it.
const MD_IMAGE_RE = /!\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)[^)]*\)/g;
// The same, for a plain link (a `[` NOT preceded by `!`, so an image never
// matches here).
const MD_LINK_RE = /(?<!!)\[[^\]]*\]\(\s*(<[^>]+>|[^)\s]+)[^)]*\)/g;
// The one src the host leaves untouched: an external http(s) link (never
// fetched by the review UI — rendered as a literal link). Everything else must
// be an absolute path to a file in the agent's own container. `attachment:` is
// deliberately NOT here: it's Greenhouse's internal scheme for already-stored
// attachments, so letting an agent pass one through would let it embed some
// other conversation's attachment — rejectReservedImageSrc catches it.
const PASSTHROUGH_SRC_RE = /^https?:/i;

// Reserved schemes an agent must not use as an image src. data:/sandbox-file:
// are the removed inline mechanisms; attachment: is internal to Greenhouse.
// Reject with a hint rather than letting the host try to read a bogus "file".
function rejectReservedImageSrc(src) {
  if (/^data:/i.test(src)) {
    throw {
      code: -32602,
      message:
        'attachment error: inline data: images are no longer supported — save the image to a file ' +
        'and reference it with a plain Markdown image at its absolute container path, e.g. ' +
        '![shot](/tmp/shot.png)',
    };
  }
  if (/^sandbox-file:/i.test(src)) {
    throw {
      code: -32602,
      message:
        'attachment error: the sandbox-file: prefix is gone — use the plain absolute container ' +
        `path, e.g. ![shot](${src.replace(/^sandbox-file:/i, '')})`,
    };
  }
  if (/^attachment:/i.test(src)) {
    throw {
      code: -32602,
      message:
        'attachment error: attachment: URLs are internal to Greenhouse — reference your own image ' +
        'by its absolute container path, e.g. ![shot](/tmp/shot.png)',
    };
  }
}

// The checks every copied-out attachment shares — an absolute container path
// (the host copies straight out of the container, so any absolute path works and
// there's no workspace-only restriction), a real file, under the size ceiling.
// Each kind passes its own wording for the two mistakes that actually happen (a
// relative path, a file that isn't there); the extension has already been
// checked by the caller. Throws an MCP error the agent sees.
function checkContainerFile(src, { absolute, missing }) {
  if (!path.isAbsolute(src)) {
    throw { code: -32602, message: `attachment error: ${absolute}` };
  }
  let stat;
  try {
    stat = fs.statSync(src);
  } catch {
    throw { code: -32602, message: `attachment error: ${missing}` };
  }
  if (!stat.isFile()) {
    throw { code: -32602, message: `attachment error: "${src}" is not a file` };
  }
  if (stat.size > ATTACHMENT_MAX_BYTES) {
    throw { code: -32602, message: `attachment error: file too large "${src}"` };
  }
}

// Validate one referenced image file inside the container.
function checkContainerImageFile(src) {
  const ext = path.extname(src).toLowerCase();
  if (!ATTACHMENT_EXT_MIME[ext]) {
    // A bundle written without its scheme. The whole point of requiring one is
    // that `.html` alone does not say what to do with the file, so say what the
    // agent almost certainly meant rather than answering with the image types.
    if (WIDGET_FILE_RE.test(src)) {
      throw {
        code: -32602,
        message:
          `attachment error: "${src}" is an HTML bundle, not an image: attach it as a widget by ` +
          `putting the widget: scheme on the path, e.g. ![Sound palette](widget:${src}), and it ` +
          'is framed as a live demo right where you wrote it',
      };
    }
    // The same mistake with the other scheme: an archive is not an image either,
    // and `.tar.gz` says as little about what to do with the file as `.html` does.
    if (/\.(tar|tgz|tar\.gz|zip)$/i.test(src)) {
      throw {
        code: -32602,
        message:
          `attachment error: "${src}" is an archive, not an image: attach it as a live demo by ` +
          `putting the demo: scheme on the path, e.g. ![The new inbox](demo:${src}), and the ` +
          'human gets a Launch button for it right where you wrote it',
      };
    }
    throw {
      code: -32602,
      message:
        `attachment error: unsupported image type "${src}" — use png, jpg, gif, webp, or svg ` +
        '(audio/video: webm, mp3, wav; terminal recording: cast; widget: an .html bundle behind ' +
        'the widget: scheme)',
    };
  }
  checkContainerFile(src, {
    absolute:
      `image path "${src}" must be absolute — give the full path to the file ` +
      'in your container, e.g. /workspace/repo/.agent/shot.png or /tmp/shot.png',
    missing:
      `image file not found "${src}" — save the screenshot to that absolute ` +
      'path in your container first, then reference it with a plain Markdown image',
  });
}

// Validate one referenced drawing inside the container — the image rules with
// the extension already checked by the caller. Deliberately NOT the doc rules: a
// drawing is copied out, so `/tmp` is fine and it does not have to be committed.
function checkContainerDrawingFile(src) {
  if (/^(data|sandbox-file|attachment):/i.test(src)) {
    throw {
      code: -32602,
      message:
        `attachment error: "${src}" is not a drawing reference — save the .excalidraw file in your ` +
        'container and link it by its absolute path, e.g. [system.excalidraw](/tmp/system.excalidraw)',
    };
  }
  checkContainerFile(src, {
    absolute:
      `drawing path "${src}" must be absolute — give the full path to the ` +
      'file in your container, e.g. /workspace/repo/.agent/system.excalidraw',
    missing:
      `drawing not found "${src}" — write the .excalidraw JSON to that ` +
      'absolute path first, then link it',
  });
}

// Validate one referenced terminal recording — a clip's rules with a smaller
// ceiling, since the review parses and replays the whole file rather than
// streaming it.
function checkContainerCastFile(src) {
  if (/^(data|sandbox-file|attachment):/i.test(src)) {
    throw {
      code: -32602,
      message:
        `attachment error: "${src}" is not a terminal-recording reference — record one with ` +
        '`asciinema rec /tmp/demo.cast -c "<command>"` and reference it by its absolute path',
    };
  }
  checkContainerFile(src, {
    absolute:
      `recording path "${src}" must be absolute — give the full path to the file ` +
      'in your container, e.g. /tmp/demo.cast',
    missing:
      `recording not found "${src}" — record it first with ` +
      '`asciinema rec /tmp/demo.cast -c "<command>"`, then reference it',
  });
  if (fs.statSync(src).size > CAST_MAX_BYTES) {
    throw {
      code: -32602,
      message:
        `attachment error: terminal recording "${src}" is larger than 2 MB — record a shorter ` +
        'session, or one that prints less',
    };
  }
}

// Validate one referenced audio/video clip — the same rules again (copied out,
// so anywhere in the container is fine), whichever form it was written in.
function checkContainerMediaFile(src) {
  if (/^(data|sandbox-file|attachment):/i.test(src)) {
    throw {
      code: -32602,
      message:
        `attachment error: "${src}" is not a media reference — save the clip in your container and ` +
        'reference it by its absolute path, e.g. ![demo](/tmp/demo.webm)',
    };
  }
  checkContainerFile(src, {
    absolute:
      `media path "${src}" must be absolute — give the full path to the file ` +
      'in your container, e.g. /workspace/repo/.agent/demo.webm or /tmp/clip.mp3',
    missing:
      `media file not found "${src}" — write the clip to that absolute path in ` +
      'your container first, then reference it',
  });
}

// Validate one referenced widget bundle inside the container: the copied-out
// rules (absolute, a real file, not a directory) plus the two this kind needs of
// its own. The smaller ceiling is a cast's reason — the review parses and runs
// the whole file rather than streaming it — and the extension check is where the
// two mistakes a bundle invites get named, a *directory* a build wrote and a
// bare `.js` bundle, neither of which can be framed on its own.
function checkContainerWidgetFile(src) {
  const ref = parseWidgetRef(src);
  if (!ref) {
    throw {
      code: -32602,
      message:
        `attachment error: "${src}" is not a usable widget reference: write the scheme followed ` +
        'by the absolute path to your bundle, e.g. ![Sound palette](widget:/tmp/widget.html)',
    };
  }
  // `widget://tmp/x.html` is a real URI, but it means the host `tmp` and the
  // path `/x.html`, not the file `/tmp/x.html`. Say so rather than guessing.
  if (ref.host) {
    throw {
      code: -32602,
      message:
        `attachment error: "${src}" reads "${ref.host}" as a host name, because two slashes after ` +
        'the scheme start an authority. A widget is a file in your container, so write one slash, ' +
        `e.g. ![Sound palette](widget:/${ref.host}${ref.file})`,
    };
  }
  const { file, height } = ref;
  if (!WIDGET_FILE_RE.test(file)) {
    throw {
      code: -32602,
      message:
        `attachment error: "${file}" must be a single .html file with its CSS and JS inlined ` +
        '(bundle it, e.g. esbuild --bundle, then inline the output): a directory or a bare .js ' +
        'bundle cannot be framed on its own',
    };
  }
  checkContainerFile(file, {
    absolute:
      `widget path "${file}" must be absolute — give the full path to the file in your ` +
      'container, e.g. ![Sound palette](widget:/tmp/widget.html)',
    missing:
      `widget bundle not found "${file}" — write the self-contained HTML to that absolute ` +
      'path first, then attach it',
  });
  if (fs.statSync(file).size > WIDGET_MAX_BYTES) {
    throw {
      code: -32602,
      message:
        `attachment error: widget bundle too large "${file}" — the limit is ${WIDGET_MAX_MB} MB, ` +
        'because the review parses and runs the whole file on render rather than streaming it',
    };
  }
  // An empty `?height=` says nothing rather than saying zero, and the host reads
  // it that way too (attachments.ts's widgetHeight) — so it is not an error here.
  if (String(height ?? '').trim() !== '' && !Number.isFinite(Number(height))) {
    throw {
      code: -32602,
      message:
        `attachment error: widget height "${height}" is not a number of CSS pixels — write it as ` +
        `?height=320 (${WIDGET_HEIGHT_MIN}-${WIDGET_HEIGHT_MAX}, default ${WIDGET_HEIGHT_DEFAULT})`,
    };
  }
}

// Validate one referenced live-demo archive inside the container: the copied-out
// rules (absolute, a real file, not a directory) plus the two this kind needs of
// its own — that it is really a tar, and that it holds a Containerfile.
//
// Both of those are checked *here* rather than at launch time on purpose. The
// launch happens after the turn has ended, possibly weeks later and possibly
// after the request has been integrated, so an archive that cannot build is a
// dead button the agent is no longer around to fix. A tool error is.
function checkContainerDemoFile(src) {
  const ref = parseDemoRef(src);
  if (!ref) {
    throw {
      code: -32602,
      message:
        `attachment error: "${src}" is not a usable demo reference: write the scheme followed ` +
        'by the absolute path to your archive, e.g. ![The new inbox](demo:/tmp/demo.tar.gz)',
    };
  }
  // `demo://tmp/x.tar.gz` is a real URI, but it means the host `tmp` and the path
  // `/x.tar.gz`, not the file `/tmp/x.tar.gz`. Say so rather than guessing.
  if (ref.host) {
    throw {
      code: -32602,
      message:
        `attachment error: "${src}" reads "${ref.host}" as a host name, because two slashes after ` +
        'the scheme start an authority. A demo is a file in your container, so write one slash, ' +
        `e.g. ![The new inbox](demo:/${ref.host}${ref.file})`,
    };
  }
  const { file } = ref;
  if (DEMO_WRONG_FORMAT_RE.test(file)) {
    throw {
      code: -32602,
      message:
        `attachment error: "${file}" is not a tar — a live demo is a tar archive, gzipped or not, ` +
        'because that is what can be handed to the image build as-is: ' +
        '`tar czf /tmp/demo.tar.gz Containerfile <the files it copies in>`',
    };
  }
  checkContainerFile(file, {
    absolute:
      `demo path "${file}" must be absolute — give the full path to the archive in your ` +
      'container, e.g. ![The new inbox](demo:/tmp/demo.tar.gz)',
    missing:
      `demo archive not found "${file}" — build the archive at that absolute path first ` +
      '(`tar czf /tmp/demo.tar.gz Containerfile …`), then attach it',
  });
  if (fs.statSync(file).size > DEMO_MAX_BYTES) {
    throw {
      code: -32602,
      message:
        `attachment error: demo archive too large "${file}" — the limit is ${DEMO_MAX_MB} MB. ` +
        'Let the Containerfile fetch what it needs at build time instead of carrying it: a demo ' +
        'that installs its own dependencies is normally a few kilobytes',
    };
  }
  checkDemoArchiveContents(file);
}

// Read the archive far enough to answer the two questions a launch will ask of
// it: is this a tar, and is there a Containerfile in its root? Deliberately a
// plain read rather than a library — a tar is a sequence of 512-byte headers, so
// the name at offset 0 and the size at 124 are all it takes to walk one, and the
// host reads it the same way (orchestrator/src/demo-archive.js).
function checkDemoArchiveContents(file) {
  let buf;
  try {
    buf = fs.readFileSync(file);
    if (buf.length > 2 && buf[0] === GZIP_MAGIC[0] && buf[1] === GZIP_MAGIC[1]) {
      buf = zlib.gunzipSync(buf);
    }
  } catch (e) {
    throw {
      code: -32602,
      message:
        `attachment error: could not read the demo archive "${file}" (${(e && e.message) || e}) — ` +
        'it has to be a tar, gzipped or not',
    };
  }
  const names = [];
  for (let off = 0; off + 512 <= buf.length; ) {
    if (buf.toString('ascii', off + TAR_MAGIC_OFF, off + TAR_MAGIC_OFF + 5) !== 'ustar') {
      off += 512;
      continue;
    }
    names.push(buf.toString('utf8', off, off + 100).replace(/\0.*$/s, '').replace(/^\.\//, ''));
    const size = parseInt(buf.toString('ascii', off + 124, off + 136).replace(/\0.*$/s, '').trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) break;
    off += 512 + Math.ceil(size / 512) * 512;
  }
  if (!names.length) {
    throw {
      code: -32602,
      message:
        `attachment error: "${file}" is not a tar archive — build it with ` +
        '`tar czf /tmp/demo.tar.gz Containerfile <the files it copies in>`',
    };
  }
  if (!names.includes('Containerfile')) {
    throw {
      code: -32602,
      message:
        `attachment error: the demo archive "${file}" has no Containerfile in its root — it holds ` +
        `${names.slice(0, 8).join(', ')}. A live demo is a standalone Containerfile (its own FROM ` +
        'and its own CMD, serving $DEMO_PORT bound to 0.0.0.0) plus whatever it copies in',
    };
  }
}

// Validate one referenced Markdown doc inside the container — like an image
// (real file, size ceiling), but it MUST resolve inside the repo checkout, so
// both a repo-relative path and the equivalent absolute one are accepted and
// anything outside is rejected. Smaller ceiling than an image: a doc is rendered
// in a side sheet, not downloaded.
function checkContainerDocFile(src) {
  if (/^(data|sandbox-file|attachment):/i.test(src)) {
    throw {
      code: -32602,
      message:
        `attachment error: "${src}" is not a Markdown doc reference — point at a .md file in the ` +
        'repo, e.g. [Design notes](design/notes.md)',
    };
  }
  const abs = path.isAbsolute(src) ? path.normalize(src) : path.resolve(REPO_ROOT, src);
  const rel = path.relative(REPO_ROOT, abs);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw {
      code: -32602,
      message:
        `attachment error: a Markdown doc must be a file in the repo (${REPO_ROOT}) — "${src}" is ` +
        'outside it. Write the doc inside the checkout and commit it on the branch, then link it ' +
        'by its repo-relative path, e.g. [Design notes](design/notes.md)',
    };
  }
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw {
      code: -32602,
      message:
        `attachment error: Markdown doc not found "${src}" (looked at ${abs}) — write the doc in ` +
        'the repo first (committing it on the branch is the point), then link it',
    };
  }
  if (!stat.isFile()) {
    throw { code: -32602, message: `attachment error: "${src}" is not a file` };
  }
  if (stat.size > DOC_MAX_BYTES) {
    throw {
      code: -32602,
      message:
        `attachment error: Markdown doc too large "${src}" (limit ` +
        `${DOC_MAX_BYTES / 1024 / 1024} MB) — link a shorter write-up`,
    };
  }
}

// Every Markdown image in every free-text field must point at a real container
// file — an image (see checkContainerImageFile), an audio/video clip
// (checkContainerMediaFile), a `widget:` bundle (checkContainerWidgetFile) or a
// `demo:` archive (checkContainerDemoFile) — and so must every Markdown *link* to
// a `.md` doc (checkContainerDocFile), a `.excalidraw` drawing
// (checkContainerDrawingFile) or a clip. A link to an `.html` file is refused,
// since a bundle is attached as a `widget:` image. Any other link (http(s), or
// a target that is none of those) is left alone.
function validateImages(args) {
  if (!args) return;
  for (const value of Object.values(args)) {
    if (typeof value !== 'string') continue;
    if (value.includes('![')) {
      for (const [, rawSrc] of value.matchAll(MD_IMAGE_RE)) {
        const src = rawSrc.replace(/^<|>$/g, '').trim();
        if (!src || PASSTHROUGH_SRC_RE.test(src)) continue;
        rejectReservedImageSrc(src);
        // First, because it is the one kind named by its scheme rather than by
        // its extension — and its path ends in `.html`, which no other arm wants.
        if (WIDGET_REF_RE.test(src)) checkContainerWidgetFile(src);
        else if (DEMO_REF_RE.test(src)) checkContainerDemoFile(src);
        else if (CAST_SRC_RE.test(src)) checkContainerCastFile(src);
        else if (MEDIA_SRC_RE.test(src)) checkContainerMediaFile(src);
        else checkContainerImageFile(src);
      }
    }
    if (value.includes('](')) {
      for (const [, rawSrc] of value.matchAll(MD_LINK_RE)) {
        const src = rawSrc.replace(/^<|>$/g, '').trim();
        if (!src || PASSTHROUGH_SRC_RE.test(src)) continue;
        // A widget written as a link would pass every check below (it is none of
        // these kinds) and then reach the human as literal Markdown source,
        // which is worse than an error. It is a thing to *show*, so say so.
        if (WIDGET_REF_RE.test(src)) {
          throw {
            code: -32602,
            message:
              `attachment error: "${src}" is a widget, which is shown rather than handed over — ` +
              'write it as a Markdown image, e.g. ![Sound palette](widget:/tmp/widget.html)',
          };
        }
        // A live demo is the same: shown, not handed over.
        if (DEMO_REF_RE.test(src)) {
          throw {
            code: -32602,
            message:
              `attachment error: "${src}" is a live demo, which is shown rather than handed ` +
              'over — write it as a Markdown image, e.g. ![The new inbox](demo:/tmp/demo.tar.gz)',
          };
        }
        // A bundle linked by its bare path: in a message body a link to a
        // container path opens nothing, so the human would get a dead link
        // where the widget should be. Same hint as checkContainerImageFile's.
        if (WIDGET_FILE_RE.test(src.replace(/[?#].*$/, ''))) {
          throw {
            code: -32602,
            message:
              `attachment error: "${src}" is an HTML bundle, and a link to it opens nothing in ` +
              'the review: attach it as a widget, a Markdown image with the widget: scheme on ' +
              `the path, e.g. ![Sound palette](widget:${src}), and it is framed as a live demo ` +
              'right where you wrote it',
          };
        }
        if (DRAWING_SRC_RE.test(src)) checkContainerDrawingFile(src);
        else if (CAST_SRC_RE.test(src)) checkContainerCastFile(src);
        else if (MEDIA_SRC_RE.test(src)) checkContainerMediaFile(src);
        // A doc link may end in a heading's `#fragment`, which is not part of the path.
        else if (DOC_SRC_RE.test(src.replace(/#.*$/, ''))) {
          checkContainerDocFile(src.replace(/#.*$/, ''));
        }
      }
    }
  }
}

function writeSignal(type, payload) {
  fs.mkdirSync(path.dirname(SIGNAL_FILE), { recursive: true });
  const line = JSON.stringify({
    task_id: TASK_ID,
    session_id: SESSION_ID,
    seq: seq++,
    ts: null, // host stamps on read
    type,
    payload,
  });
  fs.appendFileSync(SIGNAL_FILE, line + '\n');
}

// --- request lookup (mcp-contract.md §4.7) ----------------------------------
// The other requests filed against this project, as a snapshot the orchestrator
// drops next to the signal channel before each turn (its request-index.ts). The
// signal channel is one-way, so a tool cannot ask the host anything — but
// /workspace is a host bind mount, so the answer can be waiting there. Searching
// it here rather than host-side is what makes a lookup free: no round-trip, and
// no host handler to be up.
//
// No file = the project has this turned off (or an orchestrator too old to write
// one). That's reported as a plain tool error, not an empty result — "there are
// no other requests" and "you can't see them" are different answers.
const REQUEST_INDEX_FILE = path.join(path.dirname(SIGNAL_FILE), 'requests.json');
const FIND_LIMIT_DEFAULT = 10;
const FIND_LIMIT_MAX = 50;
// How much of a hit's request text / agent summary comes back. A single hit is
// the "tell me about this one" case and gets the whole excerpt the snapshot
// carries; a list is for picking which one to look at next.
const FIND_EXCERPT_LIST = 400;
const FIND_EXCERPT_SOLO = 4000;
// Shorter than this, an abbreviated sha matches too much of any history to mean
// anything (git's own default abbreviation is 7).
const COMMIT_PREFIX_MIN = 4;

function readRequestIndex() {
  try {
    const index = JSON.parse(fs.readFileSync(REQUEST_INDEX_FILE, 'utf8'));
    return Array.isArray(index.requests) ? index : null;
  } catch {
    return null;
  }
}

const day = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null);
const cut = (s, max) =>
  String(s || '').length > max ? String(s).slice(0, max).trimEnd() + '…' : String(s || '');

// Every term must appear somewhere; a term in the title (or the id) counts for
// more than one buried in the request text, so "scroll jank" ranks the request
// that was about it over the ten that mention it in passing.
function scoreQuery(r, terms) {
  const strong = `${r.id} ${r.title}`.toLowerCase();
  const all = `${r.id}\n${r.title}\n${r.request}\n${r.summary}`.toLowerCase();
  let score = 0;
  for (const t of terms) {
    if (!all.includes(t)) return 0;
    score += strong.includes(t) ? 3 : 1;
  }
  return score;
}

function shapeRequest(r, max) {
  return {
    id: r.id,
    title: r.title,
    status: r.status,
    base: r.base,
    branch: r.branch,
    created: day(r.created),
    updated: day(r.updated),
    commits: r.commits || [],
    request: cut(r.request, max),
    summary: cut(r.summary, max),
  };
}

function findRequests(args) {
  const index = readRequestIndex();
  if (!index) {
    throw {
      code: -32602,
      message:
        'find_requests is not available for this project: looking up other requests is a ' +
        'per-project setting and it is switched off (Project settings → Requests). Work from ' +
        'the request you were given, and the repository history, instead.',
    };
  }
  const id = String((args && args.id) || '').trim().toLowerCase();
  const commit = String((args && args.commit) || '').trim().toLowerCase();
  const terms = String((args && args.query) || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (commit && commit.length < COMMIT_PREFIX_MIN) {
    throw {
      code: -32602,
      message: `find_requests: \`commit\` needs at least ${COMMIT_PREFIX_MIN} characters of the sha`,
    };
  }
  let hits = index.requests;
  if (id) hits = hits.filter((r) => r.id.startsWith(id));
  if (commit) hits = hits.filter((r) => (r.commits || []).some((sha) => sha.startsWith(commit)));
  hits = terms.length
    ? hits
        .map((r) => ({ r, score: scoreQuery(r, terms) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || b.r.updated - a.r.updated)
        .map((x) => x.r)
    // Nothing to rank by: most recently active first, which is also the useful
    // order for a bare call ("what has been going on in this project?").
    : hits.slice().sort((a, b) => b.updated - a.updated);
  const asked = Number(args && args.limit);
  const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, FIND_LIMIT_MAX) : FIND_LIMIT_DEFAULT;
  const max = hits.length === 1 ? FIND_EXCERPT_SOLO : FIND_EXCERPT_LIST;
  const out = {
    total: hits.length,
    searched: index.requests.length,
    requests: hits.slice(0, limit).map((r) => shapeRequest(r, max)),
  };
  if (hits.length > limit) {
    out.note =
      `${hits.length - limit} more match — narrow the query, or raise \`limit\` (max ${FIND_LIMIT_MAX}).`;
  } else if (!hits.length) {
    out.note =
      `No match among this project's ${index.requests.length} other requests (your own is never ` +
      `in here). Try fewer or different words — matching is plain substring, not semantic.`;
  }
  return out;
}

// --- Tool definitions (schemas mirror design/mcp-contract.md §4) ------------
const TERMINAL = new Set(['ask_human', 'submit_for_review', 'answer_side_question']);

const SUBMIT_DESCRIPTION =
  'Hand off the branch for review. Put your sign-off message to the human in the `reply` ' +
  'field here, along with whatever review artifact lets them judge the change in place; a ' +
  'change whose interactivity is the whole point wants a live demo attached as a tar archive ' +
  'with the `demo:` scheme. A long write-up that would bloat the reply belongs in a Markdown ' +
  'file in the repo instead: commit it on the branch, link it ' +
  '(`[Design notes](design/notes.md)`), and the human opens it rendered in a side sheet. ' +
  'Terminal: this ends your turn — stop immediately after it returns, and do not call it (or ' +
  'any other tool) again.';
const REPLY_DESCRIPTION =
  'Conversational reply addressed directly to the human, posted as your comment in ' +
  'the request conversation; the turn that asked you to submit says what this ' +
  'reply\'s job is. Speak to them ("I did X because Y — take a look at ' +
  'Z"); the diff and commits carry the detail, so a reply that ' +
  'restates them spends their attention twice. Free-text: images, clips, terminal ' +
  'recordings, Excalidraw scenes, widget demos, live demos and Markdown docs all ' +
  'attach here, ';

const TOOLS = [
  {
    name: 'ask_human',
    description:
      'Ask the human for clarification and stop. The right call when the request is ambiguous ' +
      'in a way that is costly to guess wrong (scope, data model, breaking behavior), or when a ' +
      'decision is not yours to take, such as extending a contract other projects inherit. ' +
      'Asking parks the task until the human returns, so batch every open question into this ' +
      'one call, ground each in the code you read, and offer options wherever a pick beats an ' +
      'essay. A wrong guess on scope costs the human more than the wait does, so do not avoid ' +
      'this tool merely because it ends the turn, and do not reach for suggest_task instead: a ' +
      'suggestion defers work, not the decision this request needs. Terminal: end your turn ' +
      'after calling.',
    inputSchema: {
      type: 'object',
      required: ['questions'],
      properties: {
        questions: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'text', 'kind'],
            properties: {
              id: { type: 'string' },
              text: { type: 'string' },
              kind: { enum: ['free', 'choice'] },
              options: { type: 'array', items: { type: 'string' } },
              multi: { type: 'boolean' },
            },
          },
        },
        context: {
          type: 'string',
          description:
            'Optional: why you are blocked. ' + ATTACH_LIKE_REPLY,
        },
      },
    },
  },
  {
    name: 'submit_for_review',
    description: SUBMIT_DESCRIPTION + '\n\n' + IMAGE_ATTACH_NOTE,
    inputSchema: {
      type: 'object',
      required: ['base_branch', 'reason'],
      properties: {
        reply: {
          type: 'string',
          description: REPLY_DESCRIPTION + "exactly as this tool's own description spells out.",
        },
        base_branch: { type: 'string' },
        reason: { enum: ['initial', 'addressed_comments', 'rebased'] },
      },
    },
  },
  {
    name: 'answer_side_question',
    description:
      "Answer the human's side question about a piece of code they selected while reviewing " +
      '(you are only ever asked to call this by a turn that hands you a question_id). It is a ' +
      'QUESTION, not a work request: read whatever you need, then reply briefly — do not edit ' +
      'files, run builds, commit, or submit_for_review. Terminal: this ends your turn — stop ' +
      'immediately after it returns.',
    inputSchema: {
      type: 'object',
      required: ['question_id', 'answer'],
      properties: {
        question_id: {
          type: 'string',
          description: 'The question_id given in the prompt that asked you this.',
        },
        answer: {
          type: 'string',
          description:
            'Short conversational Markdown answer addressed to the human — a few sentences, a ' +
            'short code block only if it genuinely helps. ' + ATTACH_LIKE_REPLY,
        },
      },
    },
  },
  {
    name: 'suggest_task',
    description:
      'Propose filing a separate follow-up request for work you intentionally left out of scope ' +
      '(too big to fold into this one, or a tangent worth its own review). This creates NOTHING — ' +
      'the human sees a button with your title/description pre-filled and decides whether to ' +
      'create it, edit it first, or ignore it. Deciding still spends their attention, so file ' +
      'the suggestions you would file as requests yourself; it is not a place to set down part ' +
      'of what this request asked for, nor a substitute for ask_human when the request cannot ' +
      'proceed without the decision. Non-terminal: keep working, or call your terminal ' +
      'tool, right after.',
    inputSchema: {
      type: 'object',
      required: ['title', 'request_text'],
      properties: {
        title: { type: 'string', description: 'Short title for the follow-up request.' },
        request_text: {
          type: 'string',
          description:
            'The description that pre-fills the follow-up\'s form — write it as if filing the ' +
            'request yourself. No image attachments here (unlike other free-text fields) — this ' +
            'text is only ever a starting draft, not a message shown as-is.',
        },
        base_branch: {
          type: 'string',
          description: 'Base branch for the follow-up. Defaults to this task\'s own base branch.',
        },
        comment_id: {
          type: 'string',
          description:
            'If this follows up on a specific review comment, its comment_id — the suggestion ' +
            'then renders inline in that comment thread instead of the general conversation.',
        },
      },
    },
  },
  {
    name: 'find_requests',
    description:
      "Search the OTHER requests filed against this project — what was asked for before, what " +
      'came of it, and which commits it landed as. Use it when the request you are working on ' +
      'refers to earlier work ("like we did for X", "this regressed since Y"), when you want to ' +
      'know whether something was already tried and why it looks the way it does, or to turn a ' +
      'commit from `git log`/`git blame` into the request that produced it. Your own request is ' +
      'never in the results, and neither are unsent drafts. Read-only and non-terminal: it ' +
      "changes nothing, so call it as often as it's useful. Pass any combination of the three " +
      'filters (they are ANDed) or none at all, which returns the most recently active requests.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Words to look for in the request title, its text, and the agent\'s reply on ' +
            'submission. Plain case-insensitive substring matching, not semantic: every word must ' +
            'appear somewhere, and a hit in the title ranks higher. Prefer two or three ' +
            'distinctive words ("scroll jank", "sqlite migration") over a sentence.',
        },
        id: {
          type: 'string',
          description:
            'A request id, or the start of one — the 8-character id shown on every result here ' +
            '(also the `task/<id>` branch name). A single hit comes back with much more of its ' +
            'text than a list does, so this is how you read one request properly.',
        },
        commit: {
          type: 'string',
          description:
            'A commit sha (abbreviated is fine, 4+ chars) to trace back to the request that ' +
            'produced it — the answer to "why is this line like this?" after a `git blame`. Only ' +
            'commits that actually landed in the repository are attributable this way; a request ' +
            'still in review has its commits in its own clone, so it reports none.',
        },
        limit: {
          type: 'number',
          description: `How many requests to return (default ${FIND_LIMIT_DEFAULT}, max ${FIND_LIMIT_MAX}).`,
        },
      },
    },
  },
  {
    name: 'reply_to_comment',
    description:
      'Thread a reply to a review comment — including to say you changed the code it asked ' +
      'about. Your commits show up on their own in the conversation timeline, and only the ' +
      'human ever resolves a thread, so a reply is all there is to do here. Non-terminal.',
    inputSchema: {
      type: 'object',
      required: ['comment_id', 'text'],
      properties: {
        comment_id: { type: 'string' },
        text: {
          type: 'string',
          description:
            'Short Markdown reply — a sentence or two, like a human author replying inline. ' +
            ATTACH_LIKE_REPLY,
        },
      },
    },
  },
  {
    name: 'add_comment',
    description:
      'Leave a comment of your own on the diff you are handing over — the review-comment ' +
      'equivalent of a note in the margin, for what a reviewer needs to know *at a place in the ' +
      'code* rather than in your submission reply: "this whole file is generated, review the ' +
      'generator instead", "this commit is the mechanical half of the rename". Anchor it as ' +
      'coarsely as the note deserves: no `line` comments on the whole file, no `file` either ' +
      'comments on a whole commit. It becomes a normal review thread — the human replies to it, ' +
      'and resolves it to dismiss it — but it is NOT a review comment addressed to you, so it ' +
      'never comes back at you in a later review batch. Prefer few and specific: a note per file ' +
      'is noise, and anything about the change as a whole belongs in your submit_for_review ' +
      'reply instead. Non-terminal.',
    inputSchema: {
      type: 'object',
      required: ['body'],
      properties: {
        body: {
          type: 'string',
          description:
            'Short Markdown note — a sentence or two, like a human author\'s inline comment. ' +
            ATTACH_LIKE_REPLY,
        },
        file: {
          type: 'string',
          description:
            'Repo-relative path the note is about (e.g. `app/src/renderer/src/icons.tsx`). ' +
            'Omit to comment on the whole commit instead.',
        },
        line: {
          type: 'number',
          description:
            'A 1-based line number in `file`, as of the commit anchored to, if the note really is ' +
            'about one line. Omit for the whole file, which is the usual case for a note of yours.',
        },
        commit: {
          type: 'string',
          description:
            'Commit on your branch the note is about (sha, abbreviated is fine). Defaults to your ' +
            'branch tip — pass an earlier commit when the note is about that commit specifically.',
        },
      },
    },
  },
  {
    name: 'dispute_comment',
    description: 'Push back on a review comment. Non-terminal.',
    inputSchema: {
      type: 'object',
      required: ['comment_id', 'reasoning'],
      properties: {
        comment_id: { type: 'string' },
        reasoning: {
          type: 'string',
          description:
            'Short Markdown reasoning — a sentence or two. ' + ATTACH_LIKE_REPLY,
        },
      },
    },
  },
];
const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

// Every tool declares the arguments it requires, and until now nothing checked
// them: a call that named a field slightly off — `reply` where reply_to_comment
// says `text` — came back `{ok:true}` and left a signal the host applied as a
// reply with an empty body, which the review renders as an "Agent" row with
// nothing in it. Check the schema's own `required` list here so the agent sees
// what it got wrong while the turn is still running (§3), and name the keys it
// did pass so a near-miss is obvious from the message alone.
function validateRequiredArgs(name, args) {
  const schema = (TOOLS.find((t) => t.name === name) || {}).inputSchema || {};
  const props = schema.properties || {};
  const a = args && typeof args === 'object' ? args : {};
  for (const key of schema.required || []) {
    const v = a[key];
    const present =
      v != null &&
      (typeof v === 'string' ? !!v.trim() : Array.isArray(v) ? v.length > 0 : true);
    if (present) continue;
    const prop = props[key] || {};
    const wanted = prop.enum
      ? `one of ${prop.enum.map((e) => JSON.stringify(e)).join(', ')}`
      : prop.type === 'array'
        ? 'a non-empty array'
        : `a non-empty ${prop.type || 'value'}`;
    const given = Object.keys(a);
    throw {
      code: -32602,
      message:
        `${name}: \`${key}\` is required and must be ${wanted}. ` +
        (given.length ? `You passed: ${given.join(', ')}. ` : 'You passed no arguments. ') +
        `This tool takes: ${Object.keys(props).join(', ')}.`,
    };
  }
}

// The anchor of an agent note has to be expressed the way the review's own
// anchors are (repo-relative path, line only where there's a file to hold it),
// or the note lands somewhere the review can't show it. Refused up front so the
// agent fixes the call inside the turn, rather than the host quietly coarsening
// the anchor on arrival.
function validateAddComment(args) {
  const a = args || {};
  if (!a.body || typeof a.body !== 'string' || !a.body.trim()) {
    throw { code: -32602, message: 'add_comment: `body` is required and must be a non-empty string' };
  }
  if (a.line != null && !a.file) {
    throw {
      code: -32602,
      message: 'add_comment: `line` needs a `file` — omit both to comment on the whole commit',
    };
  }
  if (a.file != null) {
    if (typeof a.file !== 'string' || !a.file.trim()) {
      throw { code: -32602, message: 'add_comment: `file` must be a non-empty repo-relative path' };
    }
    const rel = path.relative(REPO_ROOT, path.resolve(REPO_ROOT, a.file.trim()));
    if (path.isAbsolute(a.file.trim()) || rel.startsWith('..')) {
      throw {
        code: -32602,
        message:
          `add_comment: \`file\` must be relative to the repo root (e.g. "orchestrator/src/git.ts"), ` +
          `not ${JSON.stringify(a.file)} — the review anchors comments by the path the diff shows`,
      };
    }
  }
  if (a.line != null && (!Number.isInteger(a.line) || a.line < 1)) {
    throw { code: -32602, message: `add_comment: \`line\` must be a 1-based integer; got ${JSON.stringify(a.line)}` };
  }
}

function callTool(name, args) {
  if (!TOOL_NAMES.has(name)) {
    throw { code: -32602, message: `unknown tool: ${name}` };
  }
  checkToolAllowedInTurn(name);
  validateRequiredArgs(name, args);
  if (name === 'add_comment') validateAddComment(args);
  validateImages(args);
  // A lookup transitions nothing, so its signal is purely the audit line every
  // tool call leaves (§3) — the answer comes straight back from the snapshot.
  if (name === 'find_requests') {
    const found = findRequests(args || {});
    writeSignal(name, args || {});
    return { content: [{ type: 'text', text: JSON.stringify(found) }] };
  }
  writeSignal(name, args || {});
  const result = TERMINAL.has(name)
    ? {
        status: name === 'ask_human' ? 'parked' : name === 'answer_side_question' ? 'answered' : 'submitted',
        end_turn: true,
        note: 'Your turn is over. Stop now — do not call this or any other tool again until the human responds.',
      }
    : { ok: true };
  // MCP tool results are returned as content blocks.
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
}

// --- JSON-RPC plumbing ------------------------------------------------------
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}
// The MCP client that started this server, from the `initialize` request's
// clientInfo: `claude-code` for Claude Code, `codex-mcp-client` for Codex.
let clientName = '';

// The tool list as one CLI should receive it. The two CLIs shorten different
// parts of a tool (see the comment above IMAGE_ATTACH_NOTE), so the attachment
// note goes where the asking CLI delivers it whole: on the tool description by
// default, which is where Codex reads it, and on submit_for_review's `reply`
// property for Claude Code, which cuts every tool description at 2,048
// characters but passes property descriptions through unchanged.
function toolsFor(client) {
  if (client !== 'claude-code') return TOOLS;
  return TOOLS.map((tool) => {
    if (tool.name !== 'submit_for_review') return tool;
    const { properties } = tool.inputSchema;
    return {
      ...tool,
      description: SUBMIT_DESCRIPTION,
      inputSchema: {
        ...tool.inputSchema,
        properties: {
          ...properties,
          reply: {
            ...properties.reply,
            description: REPLY_DESCRIPTION + 'as follows.\n\n' + IMAGE_ATTACH_NOTE,
          },
        },
      },
    };
  });
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}
function replyError(id, error) {
  send({ jsonrpc: '2.0', id, error });
}

function handle(msg) {
  const { id, method, params } = msg;
  switch (method) {
    case 'initialize':
      clientName = String((params && params.clientInfo && params.clientInfo.name) || '');
      return reply(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'greenhouse-agent', version: '0.0.1-stub' },
      });
    case 'notifications/initialized':
      return; // notification, no response
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: toolsFor(clientName) });
    case 'tools/call':
      try {
        return reply(id, callTool(params && params.name, params && params.arguments));
      } catch (e) {
        return replyError(id, {
          code: e.code || -32603,
          message: e.message || String(e),
        });
      }
    default:
      if (id !== undefined) {
        return replyError(id, { code: -32601, message: `method not found: ${method}` });
      }
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try {
    msg = JSON.parse(s);
  } catch {
    process.stderr.write(`[stub] bad JSON: ${s}\n`);
    return;
  }
  handle(msg);
});
rl.on('close', () => process.exit(0));
