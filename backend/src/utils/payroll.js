// Payroll arithmetic as plain functions (no database), so every rule can be unit-tested.
//
// Monthly staff are paid on "loss of pay" (LOP): full salary, minus one day's rate for each
// unpaid day. Daily-wage staff are paid for the days they worked.
const pad = (n) => String(n).padStart(2, '0');
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const r0 = (n) => Math.round(Number(n) || 0);

function monthDates(month) {
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: days }, (_, i) => `${month}-${pad(i + 1)}`);
}
const dowOf = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

/**
 * staff:   { monthly_salary, pay_type, daily_wage, allowance, fixed_deduction, paid_leaves_per_month,
 *            ot_rate_per_hour, date_of_joining, date_of_leaving }
 * records: [{ attendance_date, status, late_minutes, overtime_minutes }]
 * opts:    { month 'YYYY-MM', today 'YYYY-MM-DD', weeklyOff [0..6], holidays ['YYYY-MM-DD'],
 *            rules { day_basis, weekly_off_paid, holiday_paid, lates_per_half_day, ot_enabled, extra_day_paid },
 *            advances [{ id, balance, recovery: 'full'|'monthly', installment }],
 *            adjust { bonus, other_deduction, advance_recovery (number = fixed by admin, null = automatic) } }
 */
function calcPayroll(staff, records, opts) {
  const { month, today, weeklyOff = [0], holidays = [], rules = {}, advances = [], adjust = {} } = opts;
  const dates = monthDates(month);
  const D = dates.length;
  const byDate = Object.fromEntries((records || []).map((r) => [String(r.attendance_date).slice(0, 10), r]));
  const holSet = new Set(holidays.map((h) => String(h).slice(0, 10)));
  const join = staff.date_of_joining ? String(staff.date_of_joining).slice(0, 10) : null;
  const leave = staff.date_of_leaving ? String(staff.date_of_leaving).slice(0, 10) : null;

  const c = {
    present: 0, half_days: 0, absent: 0, leave_days: 0, weekoffs: 0, holidays: 0, extra_days: 0,
    not_employed: 0, pending: 0, late_count: 0, ot_minutes: 0, worked: 0,
    half_cut: 0, off_rest: 0, hol_rest: 0, // half days on working days; weekly offs / holidays not worked
  };
  const unpaid = []; // per-day reasons, for the payslip

  for (const date of dates) {
    if ((join && date < join) || (leave && date > leave)) { c.not_employed += 1; continue; }
    const r = byDate[date];
    const isHol = holSet.has(date);
    const isOff = !isHol && weeklyOff.includes(dowOf(date));
    if (r) {
      if (Number(r.late_minutes) > 0 && (r.status === 'present' || r.status === 'half')) c.late_count += 1;
      c.ot_minutes += Number(r.overtime_minutes) || 0;
    }
    const status = r ? r.status : null;
    if (status === 'present' || status === 'half') {
      const part = status === 'present' ? 1 : 0.5;
      c.worked += part;
      if (status === 'present') c.present += 1; else c.half_days += 1;
      if (isHol || isOff) {
        c.extra_days += part;
        if (isHol) c.holidays += 1; else c.weekoffs += 1;
      } else if (part < 1) {
        c.half_cut += 0.5;
        unpaid.push({ date, days: 0.5, why: 'half day' });
      }
      continue;
    }
    if (isHol) { c.holidays += 1; c.hol_rest += 1; continue; } // absent or unmarked on a holiday = holiday
    if (isOff) { c.weekoffs += 1; c.off_rest += 1; continue; }
    if (status === 'leave') { c.leave_days += 1; continue; }
    if (status === 'absent') { c.absent += 1; unpaid.push({ date, days: 1, why: 'absent' }); continue; }
    // not marked at all
    if (today && date >= today) { c.pending += 1; continue; } // not happened yet: not cut
    c.absent += 1;
    unpaid.push({ date, days: 1, why: 'not marked' });
  }

  const paidLeaveQuota = Number(staff.paid_leaves_per_month) || 0;
  const paid_leave = Math.min(c.leave_days, paidLeaveQuota);
  const unpaidLeave = c.leave_days - paid_leave;
  const perHalf = Number(rules.lates_per_half_day) || 0;
  const late_cut_days = perHalf > 0 ? Math.floor(c.late_count / perHalf) * 0.5 : 0;

  const payType = staff.pay_type === 'daily' ? 'daily' : 'monthly';
  const monthly = Number(staff.monthly_salary) || 0;
  const basis = rules.day_basis === '26' ? 26 : rules.day_basis === '30' ? 30 : D;
  const ot_hours = r2(c.ot_minutes / 60);
  const ot_amount = rules.ot_enabled && Number(staff.ot_rate_per_hour) > 0 ? r0(ot_hours * Number(staff.ot_rate_per_hour)) : 0;

  let day_rate;
  let earned;
  let lop_days;
  let payable_days;
  if (payType === 'daily') {
    day_rate = Number(staff.daily_wage) || 0;
    lop_days = 0;
    payable_days = c.worked + paid_leave;
    earned = r0(day_rate * payable_days);
  } else {
    day_rate = basis ? monthly / basis : 0;
    // weekly offs / holidays that are not paid (only the ones the person did not work)
    const offUnpaid = rules.weekly_off_paid === false ? c.off_rest : 0;
    const holUnpaid = rules.holiday_paid === false ? c.hol_rest : 0;
    lop_days = c.absent + c.half_cut + unpaidLeave + late_cut_days + offUnpaid + holUnpaid;
    const extraPaid = rules.extra_day_paid === false ? 0 : c.extra_days;
    const employedDays = D - c.not_employed;
    // pay for the days employed, minus unpaid days, plus extra days worked on offs
    const base = employedDays === D ? monthly : day_rate * employedDays;
    earned = r0(Math.max(0, base - day_rate * lop_days + day_rate * extraPaid));
    payable_days = Math.max(0, employedDays - lop_days + extraPaid);
    // nobody is paid for weekly offs and holidays alone: no day worked and no paid leave = no pay
    if (c.worked === 0 && paid_leave === 0 && c.pending === 0) { earned = 0; payable_days = 0; }
  }

  const allowance = payable_days > 0 ? r0(staff.allowance) : 0;
  const bonus = r0(adjust.bonus);
  const fixed_deduction = payable_days > 0 ? r0(staff.fixed_deduction) : 0;
  const other_deduction = r0(adjust.other_deduction);
  const gross = earned + allowance + ot_amount + bonus;
  const room = Math.max(0, gross - fixed_deduction - other_deduction);

  // advance recovery: what each open advance asks for this month, oldest first, never more than pay left
  let wanted;
  const override = adjust.advance_recovery !== null && adjust.advance_recovery !== undefined && adjust.advance_recovery !== '';
  const totalBalance = r2(advances.reduce((s, a) => s + Math.max(0, Number(a.balance) || 0), 0));
  if (override) wanted = Math.max(0, Math.min(Number(adjust.advance_recovery) || 0, totalBalance));
  else wanted = advances.reduce((s, a) => {
    const bal = Math.max(0, Number(a.balance) || 0);
    return s + (a.recovery === 'monthly' && Number(a.installment) > 0 ? Math.min(Number(a.installment), bal) : bal);
  }, 0);
  const advance_recovery = r2(Math.min(wanted, room));
  const allocation = [];
  let left = advance_recovery;
  for (const a of advances) {
    if (left <= 0) break;
    const bal = Math.max(0, Number(a.balance) || 0);
    const want = override ? bal : (a.recovery === 'monthly' && Number(a.installment) > 0 ? Math.min(Number(a.installment), bal) : bal);
    const take = r2(Math.min(want, left));
    if (take > 0) { allocation.push({ advance_id: a.id, amount: take }); left = r2(left - take); }
  }
  if (left > 0 && allocation.length) allocation[allocation.length - 1].amount = r2(allocation[allocation.length - 1].amount + left);

  const net_pay = r2(Math.max(0, gross - fixed_deduction - other_deduction - advance_recovery));

  return {
    pay_type: payType, monthly_salary: monthly, day_rate: r2(day_rate), days_in_month: D,
    counted_days: D - c.not_employed - c.pending,
    present: c.present, half_days: c.half_days, absent: c.absent, leave_days: c.leave_days, paid_leave,
    weekoffs: c.weekoffs, holidays: c.holidays, extra_days: c.extra_days,
    late_count: c.late_count, late_cut_days, lop_days: r2(lop_days), payable_days: r2(payable_days),
    ot_hours, earned, allowance, ot_amount, bonus, fixed_deduction, other_deduction,
    advance_recovery, advance_override: override ? 1 : 0, gross, net_pay,
    details: {
      basis, not_employed: c.not_employed, pending: c.pending, unpaid_leave: unpaidLeave,
      advance_balance: totalBalance, allocation, unpaid_days: unpaid,
    },
  };
}

/** Rules object from the payroll_* settings. */
function rulesFrom(s) {
  const b = (v) => String(v) === 'true' || String(v) === '1';
  return {
    day_basis: String(s.payroll_day_basis || 'calendar'),
    weekly_off_paid: b(s.payroll_weekly_off_paid),
    holiday_paid: b(s.payroll_holiday_paid),
    lates_per_half_day: Number(s.payroll_lates_per_half_day) || 0,
    ot_enabled: b(s.payroll_ot_enabled),
    extra_day_paid: b(s.payroll_extra_day_paid),
  };
}

module.exports = { calcPayroll, rulesFrom, monthDates };
