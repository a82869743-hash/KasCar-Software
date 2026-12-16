// cPanel puts an idle Node app to sleep, which stops its timers. When any request wakes it,
// run the daily jobs (each one is safe to run often: it sends only what is still due).
const MIN_GAP_MS = 15 * 60 * 1000;
let last = 0;

function runDueJobs() {
  const quiet = (name) => (err) => { if (err && err.code !== 'ER_NO_SUCH_TABLE') console.error(`[wake] ${name}:`, err.message); };
  require('./reminderSender').sendDueReminders().catch(quiet('reminders'));
  require('./stockAlerts').sendLowStockAlert().catch(quiet('stock alert'));
  require('./leadAlerts').sendLeadAlert().catch(quiet('lead alert'));
  require('./autoBackup').dailyBackup().catch(quiet('daily backup'));
  require('./mediaCleanup').removeOldVideos().catch(quiet('video cleanup'));
}

function wakeJobs(req, res, next) {
  const now = Date.now();
  if (now - last > MIN_GAP_MS) {
    last = now;
    setImmediate(runDueJobs);
  }
  next();
}

module.exports = { wakeJobs, runDueJobs };
