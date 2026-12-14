const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { forgetUser } = auth;
const { requireAdmin, denyTechnician } = require('../middleware/roles');
const { hasPerm } = require('../middleware/permissions');

// Pay details are only for roles with Payroll access
const PAY_FIELDS = ['monthly_salary', 'pay_type', 'daily_wage', 'allowance', 'fixed_deduction', 'paid_leaves_per_month', 'ot_rate_per_hour'];
// Never sent to the browser
const SECRET_FIELDS = ['pin_hash'];

/**
 * Login accounts are managed by admins only. Anyone else editing a staff member
 * could otherwise set the password of an admin's login and take it over.
 */
function stripLoginFields(req) {
  if (req.user.role === 'admin') return;
  delete req.body.username;
  delete req.body.password;
  delete req.body.disable_login;
  delete req.body.login_role;
}

// The login role is picked from the real roles list (Super Admin → Roles). When none is
// picked for a new login, it is guessed from the job title.
async function pickLoginRole(conn, req, wanted, jobTitle) {
  if (wanted) {
    const [[r]] = await conn.query('SELECT role_name FROM roles WHERE role_name = ?', [String(wanted)]);
    if (!r && wanted !== 'admin') return { error: 'Unknown login role' };
    if (wanted === 'admin' && req.user.role !== 'admin') return { error: 'Only admins can assign the admin role', status: 403 };
    return { role: String(wanted) };
  }
  let guess = mapStaffRoleToAdminRole(jobTitle);
  if (guess === 'admin' && req.user.role !== 'admin') return { error: 'Only admins can assign the admin role', status: 403 };
  // A guessed role the garage has deleted falls back to the basic staff role
  if (guess !== 'admin') {
    const [[r]] = await conn.query('SELECT role_name FROM roles WHERE role_name = ?', [guess]);
    if (!r) guess = 'staff';
  }
  return { role: guess };
}

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').readOnlyForTechnician);
// Adding or changing staff is HR work: Attendance or Payroll access (admins always)
router.use(async (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  try {
    if ((await hasPerm(req, 'perm_attendance')) || (await hasPerm(req, 'perm_payroll'))) return next();
    return res.status(403).json({ error: 'Your role cannot add or change staff' });
  } catch (err) { return next(err); }
});

// Helper to map staff roles to admin roles
function mapStaffRoleToAdminRole(staffRole) {
  if (!staffRole) return 'staff';
  const sr = staffRole.toLowerCase();
  if (sr === 'admin') return 'admin';
  if (sr.includes('manager')) return 'manager';
  if (sr.includes('advisor')) return 'service_advisor';
  if (sr.includes('accountant') || sr.includes('accounts')) return 'accountant';
  if (sr.includes('cashier')) return 'cashier';
  if (sr.includes('tech') || sr.includes('mechanic') || sr.includes('electrician') || sr.includes('painter')) return 'technician';
  return 'staff';
}

// ───── Staff Code Generator ─────
async function generateStaffCode() {
  // Next number after the highest GMS-STF-### code; other code styles are ignored
  const [rows] = await db.query("SELECT staff_code FROM staff WHERE staff_code LIKE 'GMS-STF-%'");
  const max = rows.reduce((m, r) => Math.max(m, parseInt(String(r.staff_code).split('-').pop(), 10) || 0), 0);
  let next = max + 1;
  // Never clash with a code that already exists
  for (;;) {
    const code = `GMS-STF-${String(next).padStart(3, '0')}`;
    const [[hit]] = await db.query('SELECT COUNT(*) AS n FROM staff WHERE staff_code = ?', [code]);
    if (!Number(hit.n)) return code;
    next++;
  }
}

// ───── GET /api/staff ─────
router.get('/', async (req, res) => {
  try {
    const { is_active } = req.query;
    let query = `
      SELECT s.*, au.username as login_username, au.role as login_role
      FROM staff s
      LEFT JOIN admin_users au ON s.admin_user_id = au.id
    `;
    const params = [];
    if (is_active !== undefined) {
      query += ' WHERE s.is_active = ?';
      params.push(parseInt(is_active));
    }
    query += ' ORDER BY s.staff_code ASC';
    const [rows] = await db.query(query, params);
    const seePay = await hasPerm(req, 'perm_payroll');
    const isAdmin = req.user.role === 'admin';
    for (const r of rows) {
      for (const f of SECRET_FIELDS) delete r[f];
      if (!seePay) for (const f of PAY_FIELDS) r[f] = null;
      if (!isAdmin) { delete r.login_username; delete r.login_role; }
    }
    res.json({ data: rows, can_see_pay: seePay });
  } catch (err) {
    console.error('GET /staff error:', err);
    res.status(500).json({ error: 'Failed to fetch staff' });
  }
});

// ───── POST /api/staff ─────
router.post('/', denyTechnician, async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    stripLoginFields(req);
    const seePay = await hasPerm(req, 'perm_payroll');
    if (!seePay) delete req.body.monthly_salary;
    const { full_name, role, mobile_no, date_of_joining, monthly_salary, username, password, login_role } = req.body;
    if (!full_name || !role || (seePay && !monthly_salary)) {
      await conn.rollback();
      return res.status(400).json({ error: seePay ? 'Full name, role, and monthly salary are required' : 'Full name and role are required' });
    }
    if (password && String(password).length < 6) {
      await conn.rollback();
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    let admin_user_id = null;
    if (username) {
      if (!password) {
        await conn.rollback();
        return res.status(400).json({ error: 'Password is required to create a login account' });
      }
      // Check duplicate username
      const [existing] = await conn.execute('SELECT id FROM admin_users WHERE username = ?', [username]);
      if (existing.length > 0) {
        await conn.rollback();
        return res.status(400).json({ error: 'Username already taken' });
      }
      
      const picked = await pickLoginRole(conn, req, login_role, role);
      if (picked.error) {
        await conn.rollback();
        return res.status(picked.status || 400).json({ error: picked.error });
      }
      const password_hash = await bcrypt.hash(password, 10);
      const mappedRole = picked.role;
      const [userResult] = await conn.execute(
        'INSERT INTO admin_users (username, password_hash, full_name, role) VALUES (?, ?, ?, ?)',
        [username, password_hash, full_name, mappedRole]
      );
      admin_user_id = userResult.insertId;
    }

    const staff_code = await generateStaffCode();
    const [result] = await conn.execute(
      `INSERT INTO staff (staff_code, full_name, role, mobile_no, date_of_joining, monthly_salary, admin_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [staff_code, full_name, role, mobile_no || null, date_of_joining || null, parseFloat(monthly_salary) || 0, admin_user_id]
    );

    await conn.commit();
    res.status(201).json({ id: result.insertId, staff_code, message: 'Staff member added' });
  } catch (err) {
    await conn.rollback();
    console.error('POST /staff error:', err);
    res.status(500).json({ error: 'Failed to add staff' });
  } finally {
    conn.release();
  }
});

// ───── PUT /api/staff/:id ─────
router.put('/:id', denyTechnician, async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    // Fetch existing staff details
    const [staffRows] = await conn.query('SELECT * FROM staff WHERE id = ?', [req.params.id]);
    if (staffRows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Staff member not found' });
    }
    const currentStaff = staffRows[0];
    stripLoginFields(req);
    if (!(await hasPerm(req, 'perm_payroll'))) for (const f of PAY_FIELDS) delete req.body[f];
    if (req.body.password && String(req.body.password).length < 6) {
      await conn.rollback();
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const { full_name, role, mobile_no, date_of_joining, monthly_salary, is_active, username, password, disable_login, login_role } = req.body;

    let admin_user_id = currentStaff.admin_user_id;
    const [[currentLogin]] = admin_user_id
      ? await conn.query('SELECT role FROM admin_users WHERE id = ?', [admin_user_id])
      : [[null]];

    // An existing login keeps its role unless a new one is picked
    let loginRole = currentLogin ? currentLogin.role : null;
    if (login_role || !currentLogin) {
      const picked = await pickLoginRole(conn, req, login_role, role || currentStaff.role);
      if (picked.error) {
        if (login_role || username) {
          await conn.rollback();
          return res.status(picked.status || 400).json({ error: picked.error });
        }
      } else {
        loginRole = picked.role;
      }
    }
    if (disable_login && admin_user_id && Number(admin_user_id) === Number(req.user.id)) {
      await conn.rollback();
      return res.status(400).json({ error: 'You cannot remove your own login' });
    }
    if (admin_user_id && (disable_login || username)) {
      // Never remove or demote the last admin login through the staff screen
      const login = currentLogin;
      const newRole = loginRole;
      if (login && login.role === 'admin' && (disable_login || newRole !== 'admin')) {
        const [[other]] = await conn.query("SELECT COUNT(*) AS n FROM admin_users WHERE role = 'admin' AND id != ?", [admin_user_id]);
        if (Number(other.n) === 0) {
          await conn.rollback();
          return res.status(400).json({ error: 'This is the last admin login. Make another admin first.' });
        }
      }
    }
    if (disable_login) {
      // Disabling/deleting login
      if (admin_user_id) {
        await conn.execute('DELETE FROM admin_users WHERE id = ?', [admin_user_id]);
        admin_user_id = null;
      }
    } else if (username) {
      // Check if user already exists
      if (admin_user_id) {
        // Edit existing admin user
        const [existing] = await conn.execute('SELECT id FROM admin_users WHERE username = ? AND id != ?', [username, admin_user_id]);
        if (existing.length > 0) {
          await conn.rollback();
          return res.status(400).json({ error: 'Username already taken' });
        }

        const mappedRole = loginRole;
        if (password) {
          const password_hash = await bcrypt.hash(password, 10);
          await conn.execute(
            'UPDATE admin_users SET username = ?, password_hash = ?, full_name = ?, role = ? WHERE id = ?',
            [username, password_hash, full_name || currentStaff.full_name, mappedRole, admin_user_id]
          );
        } else {
          await conn.execute(
            'UPDATE admin_users SET username = ?, full_name = ?, role = ? WHERE id = ?',
            [username, full_name || currentStaff.full_name, mappedRole, admin_user_id]
          );
        }
      } else {
        // Create new admin user
        const [existing] = await conn.execute('SELECT id FROM admin_users WHERE username = ?', [username]);
        if (existing.length > 0) {
          await conn.rollback();
          return res.status(400).json({ error: 'Username already taken' });
        }
        if (!password) {
          await conn.rollback();
          return res.status(400).json({ error: 'Password is required to create a login account' });
        }

        const password_hash = await bcrypt.hash(password, 10);
        const mappedRole = loginRole;
        const [userResult] = await conn.execute(
          'INSERT INTO admin_users (username, password_hash, full_name, role) VALUES (?, ?, ?, ?)',
          [username, password_hash, full_name || currentStaff.full_name, mappedRole]
        );
        admin_user_id = userResult.insertId;
      }
    }

    // Update staff record
    const allowedFields = ['full_name', 'role', 'mobile_no', 'date_of_joining', 'monthly_salary', 'is_active'];
    const updates = [];
    const values = [];
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates.push(`${field} = ?`);
        values.push(req.body[field]);
      }
    }

    // Include the updated admin_user_id (which could be new, unchanged, or null)
    updates.push('admin_user_id = ?');
    values.push(admin_user_id);

    values.push(req.params.id);
    await conn.execute(`UPDATE staff SET ${updates.join(', ')} WHERE id = ?`, values);

    await conn.commit();
    if (currentStaff.admin_user_id) forgetUser(currentStaff.admin_user_id);
    res.json({ message: 'Staff updated successfully' });
  } catch (err) {
    await conn.rollback();
    console.error('PUT /staff/:id error:', err);
    res.status(500).json({ error: 'Failed to update staff' });
  } finally {
    conn.release();
  }
});

// ───── PATCH /api/staff/:id/toggle ─────
router.patch('/:id/toggle', denyTechnician, async (req, res) => {
  try {
    const [rows] = await db.query('SELECT is_active FROM staff WHERE id = ?', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Staff not found' });
    const newStatus = rows[0].is_active === 1 ? 0 : 1;
    await db.execute('UPDATE staff SET is_active = ? WHERE id = ?', [newStatus, req.params.id]);
    res.json({ message: `Staff ${newStatus ? 'activated' : 'deactivated'}`, is_active: newStatus });
  } catch (err) {
    console.error('PATCH /staff/:id/toggle error:', err);
    res.status(500).json({ error: 'Failed to toggle staff status' });
  }
});

module.exports = router;
