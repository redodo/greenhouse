// Asset files the renderer imports. Vite resolves the import to the URL of the
// file it emits into the build (or, under 4 KB, to a data: URL); the esbuild
// capture harnesses get a data: URL (harness_bundle's loader for the type).
declare module '*.mp3' {
  const url: string;
  export default url;
}
