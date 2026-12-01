import { loadCloudKassaConfig, startCloudKassa } from './cloud-kassa.js';

/**
 * C26 cloud kassa process: `node dist/cloud-kassa-main.js` (container CMD).
 * The owner normally sets it up from the web cabinet (C27 control channel). Admin commands run
 * inside the same container against the loopback hub:
 *   node dist/cloud-kassa-admin.js setup | pairing-code
 */
const config = loadCloudKassaConfig(process.env);
const kassa = await startCloudKassa(config);
process.stdout.write(
  `cloud kassa ready: terminals on :${String(config.terminalPort)} for ${config.publicOrigin}` +
    (kassa.controlEnabled ? `, cabinet control on :${String(config.controlPort)}` : '') +
    '\n',
);

let stopping = false;
const stop = (signal: string) => {
  if (stopping) return;
  stopping = true;
  process.stdout.write(`cloud kassa stopping (${signal})\n`);
  kassa.close().then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('SIGINT', () => stop('SIGINT'));
