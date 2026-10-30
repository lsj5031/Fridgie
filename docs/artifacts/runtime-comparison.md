# Runtime proof, 2026-10-31

Same `fixtures/runtime/worker.js` and `wrangler.json`, SQLite class migration and
hibernating WebSocket API. Loopback listeners only, fresh synthetic DB per run.

| Observable assertion | celld 0.6.2 | Wrangler 4.156.0 |
|---|---|---|
| Worker `/health` exact JSON | passed | passed |
| HTTP missing auth, WS upgrade missing auth, cross-origin | 401 / 401 / 403 | 401 / 401 / 403 |
| Empty SQL table then exact inserted row | passed | passed |
| Two authenticated clients, echo and broadcast to both | passed | passed |
| Stop entire runtime, restart same state, exact row | passed | passed |

Commands (run on Mac):

```sh
rsync -av --exclude .runs fixtures/runtime/ claw:~/Code/experiments/fridgie-runtime-tests/
ssh -o BatchMode=yes claw 'cd ~/Code/experiments/fridgie-runtime-tests && FRIDGIE_WS_MODULE=~/Code/experiments/celld-opencode2/node_modules/ws/index.js node ~/Code/experiments/fridgie-runtime-tests/verify.mjs celld'
npm run test:runtime
```

Execution output is retained only under `~/code/fridgie-runner/logs/`:
`004-celld-fixture.log` (failed probe),
`006-celld-fixture.log` (five assertion groups passed),
`007-wrangler-fixture.log` (same five groups passed).
The harness prints executable runtime arguments, state path, checks and receipt.
Remote writes were solely the copied fixture and runtime state under the requested
test root. Existing esbuild and ws were read from the celld experiment.

Failures retained:

1. Linux has no `rg`; bounded example inspection used Python pathlib.
2. Initial probe used Node `fetch` with `Upgrade`, rejected by undici before any
   request. Replaced with a real `ws` handshake and verified 401.
3. celld warned when close callback echoed reserved code 1005. This is a fixture
   bug, not evidence of platform incompatibility. Normalize 1005/1006 to 1000.
   Both runtimes passed final rechecks without that warning:
   `011-celld-final.log`, `012-wrangler-final.log`.
4. Incorrect Solid plugin package lookup returned 404; no fallback to Solid 1.

These tests establish local fixture interoperability only. They do not establish
product authentication, cloud deployment, Linux development, or real device UI.
