import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';

// The dedicated IPC pipe carries no host commands or credentials. Its lifetime
// keeps a script from continuing after its owning Host exits unexpectedly.
process.on('disconnect', () => process.exit(1));
if (!process.connected) process.exit(1);

delete process.env.KAKA_SCRIPT_SHA256;
delete process.env.KAKA_SCRIPT_CHANGED_MESSAGE;
const entry = pathToFileURL(realpathSync(process.argv[1])).href;
// Run as a preload so Node keeps the original CLI entry, CommonJS main module,
// import.meta.main and relative module resolution. The synchronous loader owns
// the source it returns: report the exact executed entry bytes.
registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url !== entry) return loaded;
    const source = Buffer.from(loaded.source);
    process.send?.({ type: 'kaka-script-source', sha256: createHash('sha256').update(source).digest('hex') });
    return { ...loaded, source };
  },
});
// An idle completed script should exit normally even while the Host is alive.
process.channel?.unref();
