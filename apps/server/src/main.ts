import { createKilnServer } from './http/server.ts';

const port = Number(process.env['PORT'] ?? 8787);
const host = process.env['HOST'] ?? '127.0.0.1';
const databasePath = process.env['KILN_DB'] ?? 'kiln.sqlite';

const kiln = createKilnServer({ databasePath });
const bound = await kiln.listen(port, host);
console.log(`[kiln] room authority on ${bound.url} (database ${databasePath})`);

async function shutdown(): Promise<void> {
  await kiln.close();
  process.exit(0);
}

process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});
