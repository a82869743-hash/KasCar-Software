import { buildApp } from './api.js';
import { config } from './config.js';
import { logEvent, migrate } from './db.js';
import { onGatewayMessage } from './bot.js';
import { resume } from './queue.js';
import { startScheduler } from './outreach.js';
import { getSettings } from './settings.js';
import * as gateway from './gateway.js';
import * as health from './health.js';
import { start, wa } from './whatsapp.js';

process.on('unhandledRejection', (e) => console.error('[automation] unhandled', e));

await migrate();
await gateway.migrate();
await logEvent('info', 'service_start', 'Automation service started'); // counted for the rapid-restart warning
wa.onMessage = onGatewayMessage;
const flushOutbox = () => gateway.flush().catch((e) => logEvent('error', 'wa_outbox', e.message));
wa.onConnected = () => {
  resume();
  flushOutbox();
};
setInterval(() => {
  resume();
  flushOutbox();
  gateway.alertStale().catch(() => {});
  health.refresh().catch((e) => logEvent('error', 'wa_health', e.message));
}, 60000);

const app = buildApp();
app.listen(config.port, '127.0.0.1', () => console.log(`[automation] listening on 127.0.0.1:${config.port}`));

const s = await getSettings();
if (s.wa_enabled) start().catch((e) => logEvent('error', 'wa_start', e.message));
startScheduler();

