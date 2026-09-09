#!/usr/bin/env node
// A stand-in `podman` for orchestrator/test/superseded-images.test.ts, so those
// tests drive the real ensureImage/ensureProjectImage/rm (the argv they build,
// the ID they read back off a build, the guards in collectUnnamedImage) against
// a store whose every state is deterministic, instead of hoping a real podman
// can be pushed into each of them.
//
// Only acts when invoked with `--podman` as its first argument, because Node's
// test runner treats every file under test/ as a test file and would otherwise
// run this one (same reason as fixtures/stub-lsp.ts).
//
// The store is a JSON file named by GREENHOUSE_PODMAN_STATE, which the test
// writes before a run and reads back afterwards:
//   images      id → { tags }
//   containers  name → { image, removeFails }, where an image some container
//               names is one `rmi` refuses, the way podman refuses it
//   builds      the IDs the next builds produce, in order; an exhausted queue
//               means the layer cache had everything and the tag keeps its ID
//   buildFails  every `build` exits 1 with a message on stderr
//   argv        every invocation's arguments, appended in order
//
// Understands exactly the verbs podman.ts asks: `image exists`, `image inspect
// -f <format> <ref>`, `container inspect -f <format> <name>`, `build … -t <tag>
// …`, `rm -f <name>` and `rmi <ref>`.
import fs from 'node:fs';

type State = {
  images: Record<string, { tags: string[] }>;
  containers: Record<string, { image: string; removeFails?: boolean }>;
  builds: string[];
  buildFails?: boolean;
  argv: string[][];
};

if (process.argv[2] === '--podman') {
  const statePath = process.env.GREENHOUSE_PODMAN_STATE!;
  const state: State = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const args = process.argv.slice(3);
  state.argv.push(args);
  const save = () => fs.writeFileSync(statePath, JSON.stringify(state, null, 2));

  function die(msg: string, code: number): never {
    process.stderr.write(`Error: ${msg}\n`);
    save();
    process.exit(code);
  }
  // A reference is a tag or an ID, either of which podman takes.
  function resolveRef(ref: string): string | undefined {
    if (state.images[ref]) return ref;
    return Object.keys(state.images).find((id) => state.images[id].tags.includes(ref));
  }
  function mustResolve(ref: string, code: number): string {
    return resolveRef(ref) ?? die(`inspecting object: ${ref}: image not known`, code);
  }

  if (args[0] === 'image' && args[1] === 'exists') {
    save();
    process.exit(resolveRef(args[2]) ? 0 : 1);
  } else if (args[0] === 'image' && args[1] === 'inspect') {
    const id = mustResolve(args[args.length - 1], 125);
    const format = args[args.indexOf('-f') + 1];
    process.stdout.write(`${format === '{{.Id}}' ? id : String(state.images[id].tags.length)}\n`);
    save();
  } else if (args[0] === 'container' && args[1] === 'inspect') {
    const name = args[args.length - 1];
    const container = state.containers[name];
    if (!container) die(`inspecting object: no such container ${name}`, 125);
    process.stdout.write(`${container.image}\n`);
    save();
  } else if (args[0] === 'build') {
    if (state.buildFails) die('building at STEP 3/9: exit status 1', 1);
    const tag = args[args.indexOf('-t') + 1];
    const id = state.builds.shift() ?? mustResolve(tag, 125);
    for (const image of Object.values(state.images)) image.tags = image.tags.filter((t) => t !== tag);
    state.images[id] ??= { tags: [] };
    if (!state.images[id].tags.includes(tag)) state.images[id].tags.push(tag);
    // Podman prints the built image's ID on the last line of stdout whether or
    // not `-q` suppressed the step narration (verified against podman 4.3.1).
    if (!args.includes('-q')) process.stdout.write(`STEP 1/1: FROM base\nSuccessfully tagged ${tag}\n`);
    process.stdout.write(`${id}\n`);
    save();
  } else if (args[0] === 'rm') {
    const name = args[args.length - 1];
    const container = state.containers[name];
    // `podman rm -f` exits 0 for a container that is not there.
    if (container?.removeFails) die(`removing container ${name}: layer not known`, 2);
    delete state.containers[name];
    save();
  } else if (args[0] === 'rmi') {
    const id = mustResolve(args[args.length - 1], 1);
    if (Object.values(state.containers).some((c) => c.image === id)) {
      die('image used by a container: consider listing external containers and force-removing image', 2);
    }
    delete state.images[id];
    process.stdout.write(`Deleted: ${id}\n`);
    save();
  } else {
    die(`stub podman: unhandled command ${args.join(' ')}`, 127);
  }
}
