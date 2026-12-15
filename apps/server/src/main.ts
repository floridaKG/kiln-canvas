import { createKilnServer } from './http/server.ts';

const port = Number(process.env['PORT'] ?? 8787);
const host = process.env['HOST'] ?? '127.0.0.1';
const databasePath = process.env['KILN_DB'] ?? 'kiln.sqlite';
/**
 * The built canvas. Set it and this process is the whole product: the app calls its
 * own origin, so one Node process and one SQLite file serve everything. Unset, the
 * authority is the API only, exactly as before.
 */
const webDist = process.env['KILN_WEB_DIST'];

const kiln = createKilnServer({
  databasePath,
  ...(webDist === undefined || webDist === '' ? {} : { webRoot: webDist }),
});
const bound = await kiln.listen(port, host);
console.log(`[kiln] room authority on ${bound.url} (database ${databasePath})`);
console.log(
  webDist === undefined || webDist === ''
    ? '[kiln] canvas not served (KILN_WEB_DIST unset)'
    : `[kiln] serving the canvas from ${webDist}`,
);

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
