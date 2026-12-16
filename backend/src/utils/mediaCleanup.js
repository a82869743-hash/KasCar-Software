// Videos take most of the server disk. Some days after a car is delivered or billed
// (setting chk_video_keep_days, default 60; 0 keeps them for ever) its videos are deleted.
// Photos, checklists and reports are kept. The media row stays, marked removed_at, so the
// app can show "video removed" and the job's checks still count the walk-around as done.
const fs = require('fs');
const path = require('path');
const db = require('../config/db');
const { getSettings } = require('./appSettings');

const MEDIA_DIR = path.join(__dirname, '../../uploads/media');
const CLOSED = ['delivered', 'invoiced', 'done', 'cancelled'];
let running = false;

function keepDays(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 3650 ? n : 60;
}

/** Delete the videos of jobs closed more than the keep period ago. Safe to run often. */
async function removeOldVideos() {
  if (running) return { skipped: 'running' };
  const days = keepDays((await getSettings('chk_')).chk_video_keep_days);
  if (days === 0) return { skipped: 'keep for ever' };
  running = true;
  try {
    // When the car left: delivered / billed time, else the post-inspection, else the last change
    const [rows] = await db.query(
      `SELECT m.id, m.file_path, m.file_size, m.job_card_id
       FROM job_card_media m
       JOIN job_cards jc ON jc.id = m.job_card_id
       LEFT JOIN job_checklists h ON h.job_card_id = jc.id AND h.stage = 'handover'
       WHERE m.media_type = 'video' AND m.removed_at IS NULL
         AND jc.status IN (?)
         AND COALESCE(jc.closed_at, h.completed_at, jc.updated_at) < DATE_SUB(NOW(), INTERVAL ? DAY)
       ORDER BY m.id
       LIMIT 500`,
      [CLOSED, days]
    );
    let bytes = 0;
    const jobs = new Set();
    for (const r of rows) {
      const abs = path.resolve(__dirname, '../..', r.file_path || '');
      // Only ever delete inside uploads/media
      if (abs.startsWith(MEDIA_DIR + path.sep)) {
        try {
          fs.unlinkSync(abs);
        } catch (e) {
          if (e.code !== 'ENOENT') { console.error('[media cleanup]', r.file_path, e.message); continue; }
        }
      }
      await db.query('UPDATE job_card_media SET removed_at = NOW() WHERE id = ? AND removed_at IS NULL', [r.id]);
      bytes += Number(r.file_size) || 0;
      jobs.add(r.job_card_id);
    }
    if (rows.length) {
      console.log(`[media cleanup] removed ${rows.length} video(s) from ${jobs.size} job card(s), about ${Math.round(bytes / 1048576)} MB freed (kept ${days} days)`);
    }
    return { removed: rows.length, jobs: jobs.size, bytes, days, more: rows.length === 500 };
  } finally {
    running = false;
  }
}

module.exports = { removeOldVideos, keepDays };
