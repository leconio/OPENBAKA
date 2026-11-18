import { downloadTools } from './runtime-tools.mjs';
const args = process.argv.slice(2);
if (args.some((arg) => !/^--tool=[a-z][a-z0-9-]+$/.test(arg)) || args.length > 1)
  throw Error('Use --tool=<name> to download one pinned runtime tool');
await downloadTools({ only: args[0]?.slice('--tool='.length) });
