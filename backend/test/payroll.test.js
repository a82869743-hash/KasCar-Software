// Run with: npm test   (node's built-in test runner, no extra packages)
const test = require('node:test');
const assert = require('node:assert');
const { calcPayroll } = require('../src/utils/payroll');
const { checkPunch, lateMinutes, checkoutStats, distanceMeters } = require('../src/utils/attendanceCore');

const RULES = { day_basis: 'calendar', weekly_off_paid: true, holiday_paid: true, lates_per_half_day: 3, ot_enabled: false, extra_day_paid: true };
const staff = (o = {}) => ({ monthly_salary: 31000, pay_type: 'monthly', allowance: 0, fixed_deduction: 0, paid_leaves_per_month: 0, ...o });
// December 2026: 31 days, Sundays on 6, 13, 20, 27
const M = '2026-12';
const allPresent = () => {
  const out = [];
  for (let d = 1; d <= 31; d++) {
    const date = `${M}-${String(d).padStart(2, '0')}`;
    if (new Date(`${date}T00:00:00Z`).getUTCDay() !== 0) out.push({ attendance_date: date, status: 'present', late_minutes: 0 });
  }
  return out;
};
const base = (o = {}) => ({ month: M, today: '2027-01-05', weeklyOff: [0], holidays: [], rules: RULES, advances: [], adjust: {}, ...o });

test('full month present = full salary', () => {
  const r = calcPayroll(staff(), allPresent(), base());
  assert.strictEqual(r.earned, 31000);
  assert.strictEqual(r.lop_days, 0);
  assert.strictEqual(r.weekoffs, 4);
  assert.strictEqual(r.net_pay, 31000);
});

test('two absences cut two days at salary / days in month', () => {
  const recs = allPresent().map((r) => (['2026-12-02', '2026-12-03'].includes(r.attendance_date) ? { ...r, status: 'absent' } : r));
  const r = calcPayroll(staff(), recs, base());
  assert.strictEqual(r.lop_days, 2);
  assert.strictEqual(r.earned, 29000);
});

test('unmarked past working day counts as absent, future days are not cut', () => {
  const recs = allPresent().filter((r) => r.attendance_date !== '2026-12-04');
  assert.strictEqual(calcPayroll(staff(), recs, base()).lop_days, 1);
  const midMonth = allPresent().filter((r) => r.attendance_date < '2026-12-10');
  const r = calcPayroll(staff(), midMonth, base({ today: '2026-12-10' }));
  assert.strictEqual(r.lop_days, 0);
  assert.ok(r.details.pending > 0);
});

test('half day = half a day cut; 3 lates = another half day', () => {
  const recs = allPresent().map((r, i) => (i === 0 ? { ...r, status: 'half' } : i < 4 ? { ...r, late_minutes: 15 } : r));
  const r = calcPayroll(staff(), recs, base());
  assert.strictEqual(r.late_count, 3);
  assert.strictEqual(r.late_cut_days, 0.5);
  assert.strictEqual(r.lop_days, 1);
  assert.strictEqual(r.earned, 30000);
});

test('working on Sunday pays one extra day', () => {
  const recs = [...allPresent(), { attendance_date: '2026-12-06', status: 'present', late_minutes: 0 }];
  const r = calcPayroll(staff(), recs, base());
  assert.strictEqual(r.extra_days, 1);
  assert.strictEqual(r.earned, 32000);
});

test('paid leave quota, extra leave is unpaid', () => {
  const recs = allPresent().map((r) => (['2026-12-02', '2026-12-03'].includes(r.attendance_date) ? { ...r, status: 'leave' } : r));
  const r = calcPayroll(staff({ paid_leaves_per_month: 1 }), recs, base());
  assert.strictEqual(r.paid_leave, 1);
  assert.strictEqual(r.lop_days, 1);
});

test('joined mid month is paid only from joining', () => {
  const recs = allPresent().filter((r) => r.attendance_date >= '2026-12-16');
  const r = calcPayroll(staff({ date_of_joining: '2026-12-16' }), recs, base());
  assert.strictEqual(r.details.not_employed, 15);
  assert.strictEqual(r.earned, 16000);
});

test('no day worked = no pay for the Sundays either', () => {
  const r = calcPayroll(staff(), [], base());
  assert.strictEqual(r.earned, 0);
  assert.strictEqual(r.net_pay, 0);
});

test('26-day basis', () => {
  const recs = allPresent().map((r) => (r.attendance_date === '2026-12-02' ? { ...r, status: 'absent' } : r));
  const r = calcPayroll(staff({ monthly_salary: 26000 }), recs, base({ rules: { ...RULES, day_basis: '26' } }));
  assert.strictEqual(r.day_rate, 1000);
  assert.strictEqual(r.earned, 25000);
});

test('unpaid weekly offs', () => {
  const r = calcPayroll(staff(), allPresent(), base({ rules: { ...RULES, weekly_off_paid: false } }));
  assert.strictEqual(r.lop_days, 4);
  assert.strictEqual(r.earned, 27000);
});

test('daily wage pays worked days only', () => {
  const recs = allPresent().slice(0, 20);
  recs[0].status = 'half';
  const r = calcPayroll(staff({ pay_type: 'daily', daily_wage: 800 }), recs, base());
  assert.strictEqual(r.earned, 800 * 19.5);
});

test('advances: monthly installment and full recovery, capped at pay', () => {
  const adv = [{ id: 1, balance: 10000, recovery: 'monthly', installment: 2000 }, { id: 2, balance: 3000, recovery: 'full' }];
  const r = calcPayroll(staff(), allPresent(), base({ advances: adv }));
  assert.strictEqual(r.advance_recovery, 5000);
  assert.deepStrictEqual(r.details.allocation, [{ advance_id: 1, amount: 2000 }, { advance_id: 2, amount: 3000 }]);
  assert.strictEqual(r.net_pay, 26000);
  const big = calcPayroll(staff(), allPresent(), base({ advances: [{ id: 3, balance: 50000, recovery: 'full' }] }));
  assert.strictEqual(big.advance_recovery, 31000);
  assert.strictEqual(big.net_pay, 0);
});

test('admin-set recovery, bonus and deductions', () => {
  const adv = [{ id: 1, balance: 10000, recovery: 'full' }];
  const r = calcPayroll(staff({ allowance: 500, fixed_deduction: 200 }), allPresent(),
    base({ advances: adv, adjust: { advance_recovery: 1500, bonus: 1000, other_deduction: 300 } }));
  assert.strictEqual(r.gross, 32500);
  assert.strictEqual(r.advance_recovery, 1500);
  assert.strictEqual(r.net_pay, 32500 - 200 - 300 - 1500);
});

// ── attendance rules ──
const CFG = { garageLat: 19.07, garageLng: 72.87, radius: 30, maxAccuracy: 30, requireFace: true, threshold: 0.5, faces: [Array(128).fill(0.1)] };
const near = { lat: 19.07005, lng: 72.87, accuracy: 10, descriptor: Array(128).fill(0.11), blink: true };

test('geofence and face checks', () => {
  assert.ok(Math.abs(distanceMeters(19.07, 72.87, 19.07027, 72.87) - 30) < 1);
  assert.strictEqual(checkPunch(near, CFG).ok, true);
  assert.strictEqual(checkPunch({ ...near, lat: 19.0705 }, CFG).reason, 'too_far');
  assert.strictEqual(checkPunch({ ...near, accuracy: 60 }, CFG).reason, 'gps_weak');
  assert.strictEqual(checkPunch({ ...near, blink: false }, CFG).reason, 'no_blink');
  assert.strictEqual(checkPunch({ ...near, descriptor: Array(128).fill(0.3) }, CFG).reason, 'face_mismatch');
  assert.strictEqual(checkPunch(near, { ...CFG, faces: [] }).reason, 'no_face_enrolled');
  assert.strictEqual(checkPunch(near, { ...CFG, garageLat: '' }).reason, 'no_location_set');
  assert.strictEqual(checkPunch({ ...near, lat: null }, CFG).reason, 'no_gps');
});

test('late, early, overtime and short day', () => {
  assert.strictEqual(lateMinutes('2026-12-01 09:38:00', '09:30', 10), 0);
  assert.strictEqual(lateMinutes('2026-12-01 09:45:00', '09:30', 10), 15);
  const st = checkoutStats('2026-12-01 09:30:00', '2026-12-01 20:30:00', '09:30', '19:30', { otAfter: 30, halfBelowPct: 50 });
  assert.strictEqual(st.overtime, 60);
  assert.strictEqual(st.half, false);
  const short = checkoutStats('2026-12-01 09:30:00', '2026-12-01 13:00:00', '09:30', '19:30', { otAfter: 30, halfBelowPct: 50 });
  assert.strictEqual(short.half, true);
  assert.strictEqual(short.early, 390);
});
