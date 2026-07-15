#!/usr/bin/env bash
# Regression check for the sidebar request-list FLIP move animation
# (src/renderer/src/App.tsx's useFlipMove). Same headless approach as
# scripts/bench-list.sh: a throwaway Xvfb display + Electron with
# --remote-debugging-port, driven over the Chrome DevTools Protocol via Node's
# built-in http/WebSocket — no Playwright dependency.
#
# Loads bench-flip.html (a synthetic harness porting the real
# useAnimatedEntries/useFlipMove over a 40-task inbox, see that file's header)
# and drives an identical scripted sequence — 20 token ticks on the running
# row, then four selection changes, then one genuine reorder — under BOTH the
# pre-fix measurement ('rect': getBoundingClientRect, which folds in live
# transforms) and the fixed one ('offset': offsetTop/offsetLeft), reporting how
# many FLIP *move* animations each fired per scenario.
#
# Expected: the 'offset' column fires 0 on ticks/selects (nothing reordered)
# while still animating the reorder; the 'rect' column fires many spurious
# ticks/selects (the "list moves as one" bug). If 'offset' ever shows non-zero
# ticks/selects again, the wrong-measurement regression is back.
#
# Usage: scripts/bench-flip.sh (needs `bun install` done first, no build step)
set -euo pipefail
cd "$(dirname "$0")/.."

EL=node_modules/electron/dist/electron
[ -x "$EL" ] || { echo "electron not installed; run 'bun install' first" >&2; exit 1; }

DISPLAY_NUM=$(( (RANDOM % 800) + 100 ))
PORT=$(( (RANDOM % 5000) + 20000 ))

cleanup() {
  [ -n "${ELECTRON_PID:-}" ] && kill -9 -- "-$ELECTRON_PID" 2>/dev/null
  [ -n "${XVFB_PID:-}" ] && kill -9 "$XVFB_PID" 2>/dev/null
  true
}
trap cleanup EXIT

Xvfb ":$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/bench-flip-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 0.7
setsid env DISPLAY=":$DISPLAY_NUM" "$EL" --no-sandbox --disable-gpu --remote-debugging-port="$PORT" \
  "$(pwd)/scripts/bench-flip.html" \
  >/tmp/bench-flip-electron.log 2>&1 &
ELECTRON_PID=$!

CDP_PORT="$PORT" node <<'EOF'
const http = require('http');
function get(url){return new Promise((res,rej)=>{http.get(url,r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>res(JSON.parse(d)));}).on('error',rej);});}
async function main(){
  const port=process.env.CDP_PORT;
  let targets;
  for(let i=0;i<60;i++){ try{targets=await get(`http://127.0.0.1:${port}/json/list`); if(targets.some(t=>t.type==='page'))break;}catch{} await new Promise(r=>setTimeout(r,250)); }
  const page=targets&&targets.find(t=>t.type==='page');
  if(!page)throw new Error('no page target: '+JSON.stringify(targets));
  const ws=new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej;});
  let nextId=1;
  function send(method,params={}){return new Promise((res,rej)=>{const id=nextId++;const hnd=(ev)=>{const m=JSON.parse(ev.data);if(m.id===id){ws.removeEventListener('message',hnd);m.error?rej(new Error(JSON.stringify(m.error))):res(m.result);}};ws.addEventListener('message',hnd);ws.send(JSON.stringify({id,method,params}));});}
  const evalExpr=async(expression,awaitPromise=false)=>{const r=await send('Runtime.evaluate',{expression,awaitPromise,returnByValue:true});return r.result.value;};
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.navigate',{url:'file://'+process.cwd()+'/scripts/bench-flip.html'});
  for(let i=0;i<40;i++){ if(await evalExpr('window.__ready===true'))break; await new Promise(r=>setTimeout(r,250)); }

  const rect  = await evalExpr('window.__runPhase("rect")', true);
  const offset= await evalExpr('window.__runPhase("offset")', true);

  const row=(label,r)=>`  ${label.padEnd(8)} ticks=${String(r.tick).padStart(4)}  selects=${String(r.select).padStart(4)}  reorder=${String(r.reorder).padStart(4)}`;
  console.log('FLIP move animations fired (fewer is better; ticks/selects should be 0 — nothing reorders there):');
  console.log(row('rect',   rect),   '  <- pre-fix (getBoundingClientRect)');
  console.log(row('offset', offset), '  <- fix (offsetTop)');
  console.log('\nraw', JSON.stringify({ rect, offset }));
  ws.close();
}
main().catch(e=>{console.error('ERR',e);process.exit(1);});
EOF
