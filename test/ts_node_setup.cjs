// Loaded before ts-node by `npm test`: how ts-node runs in the test processes,
// which node:test starts many at a time.
//
// No compile cache. ts-node keeps TypeScript's compiled code in one file under
// the temp directory, shared by every process (v8-compile-cache-lib) and
// rewritten in place with no lock for its readers: one that read it half
// written handed V8 a broken cache, and Node died ("Fatal error … unreachable
// code") before the file's first test, a different file each time.
//
// No type check, as for the build scripts (ts-node -T): `npm run typecheck`
// checks the tests too, and doing it again in every process kept the machine
// so busy that the tests that wait on timers missed them.
const { env } = require('node:process');

env.DISABLE_V8_COMPILE_CACHE = '1';
env.TS_NODE_TRANSPILE_ONLY = 'true';
