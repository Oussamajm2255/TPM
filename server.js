import express from 'express';
import cors from 'cors';
import pg from 'pg';
import path from 'path';
import { fileURLToPath } from 'url';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));

// PostgreSQL pool — try public URL first if internal fails
const connectionString = process.env.DATABASE_PUBLIC_URL || process.env.DATABASE_URL;
console.log('DB connection:', connectionString ? 'configured' : 'MISSING');

const pool = new Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
});

// Static files (built React app)
app.use(express.static(path.join(__dirname, 'dist')));

// Health check
app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: true });
  } catch {
    res.json({ status: 'ok', db: false });
  }
});

// ============================================================
// AUTH
// ============================================================
app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body;
  try {
    const { rows } = await pool.query(
      'SELECT * FROM users WHERE LOWER(username) = LOWER($1) AND password = $2 AND active = true',
      [username, password]
    );
    if (!rows.length) return res.status(401).json({ error: 'Identifiants invalides' });
    res.json(rows[0]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// PROJECTS
// ============================================================
app.get('/api/projects', async (req, res) => {
  try {
    const { rows: projects } = await pool.query('SELECT * FROM projects ORDER BY id');
    for (const p of projects) {
      const { rows: lines } = await pool.query('SELECT * FROM lines WHERE project_id = $1 ORDER BY id', [p.id]);
      for (const l of lines) {
        const { rows: machines } = await pool.query('SELECT * FROM machines WHERE line_id = $1 ORDER BY id', [l.id]);
        l.machines = machines;
      }
      p.lines = lines;
    }
    res.json(projects);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// CHECKLIST
// ============================================================
app.get('/api/checklist', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM checklists LIMIT 1');
    if (!rows.length) return res.json(null);
    const item = rows[0];
    res.json({
      title: item.title,
      header_fields: item.header_fields,
      items: item.items,
      action_fields: item.action_fields,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// SETTINGS
// ============================================================
app.get('/api/settings', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM settings WHERE key = $1', ['main']);
    res.json(rows.length ? rows[0].value : {});
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/settings', async (req, res) => {
  try {
    await pool.query(
      'INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2',
      ['main', JSON.stringify(req.body)]
    );
    res.json(req.body);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// USERS
// ============================================================
app.get('/api/users', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT id, username, password, display_name, role, active FROM users ORDER BY id');
    res.json(rows.map(u => ({ ...u, displayName: u.display_name })));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/users', async (req, res) => {
  const u = req.body;
  try {
    await pool.query(
      `INSERT INTO users (id, username, password, display_name, role, active) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET username=$2, password=$3, display_name=$4, role=$5, active=$6`,
      [u.id, u.username, u.password, u.displayName, u.role, u.active !== false]
    );
    res.json(u);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// PLANNING
// ============================================================
app.get('/api/planning', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM planning ORDER BY date, id');
    res.json(rows.map(p => ({
      ...p,
      date: p.date instanceof Date ? p.date.toISOString().slice(0, 10) : String(p.date).slice(0, 10),
      technicianId: p.technician_id,
      projectId: p.project_id,
      lineId: p.line_id,
    })));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/planning', async (req, res) => {
  const entries = Array.isArray(req.body) ? req.body : [req.body];
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Full replacement: remove only the entries that disappeared. Deleting everything would
    // clear audits.plan_id (ON DELETE SET NULL) for every audit.
    if (entries.length > 10) await client.query('DELETE FROM planning WHERE NOT (id = ANY($1))', [entries.map(e => e.id)]);
    for (const e of entries) {
      await client.query(
        `INSERT INTO planning (id, date, technician_id, project_id, line_id, status, unplanned, reason, rescheduled, overflow)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (id) DO UPDATE SET date=$2, technician_id=$3, project_id=$4, line_id=$5, status=$6, unplanned=$7,
          reason=$8, rescheduled=$9, overflow=$10`,
        [e.id, e.date, e.technicianId || e.technician_id, e.projectId || e.project_id, e.lineId || e.line_id, e.status || 'todo', e.unplanned || false,
          e.reason || null, e.rescheduled || false, e.overflow || false]
      );
    }
    await client.query('COMMIT');
    res.json(entries);
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('POST /api/planning failed:', e.message);
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

// Update a single planning entry (status, technician, urgency…) without touching the others
const PLAN_COLUMNS = {
  date: 'date', technicianId: 'technician_id', projectId: 'project_id', lineId: 'line_id',
  status: 'status', unplanned: 'unplanned', reason: 'reason',
};

app.patch('/api/planning/:id', async (req, res) => {
  const fields = Object.keys(req.body).filter(k => Object.hasOwn(PLAN_COLUMNS, k));
  if (!fields.length) return res.status(400).json({ error: 'Nothing to update' });
  try {
    const sets = fields.map((k, i) => `${PLAN_COLUMNS[k]} = $${i + 2}`).join(', ');
    const { rowCount } = await pool.query(
      `UPDATE planning SET ${sets} WHERE id = $1`,
      [req.params.id, ...fields.map(k => req.body[k])]
    );
    if (!rowCount) return res.status(404).json({ error: 'Planning entry not found' });
    res.json({ ok: true });
  } catch (e) {
    console.error('PATCH /api/planning failed:', e.message);
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/planning', async (req, res) => {
  try {
    await pool.query('DELETE FROM planning');
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// AUDITS
// ============================================================
app.get('/api/audits', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM audits ORDER BY created_at DESC');
    res.json(rows.map(a => ({
      ...a,
      date: a.date instanceof Date ? a.date.toISOString().slice(0, 10) : String(a.date || '').slice(0, 10),
      projectId: a.project_id, projectName: a.project_name,
      lineId: a.line_id, lineName: a.line_name,
      machineIssues: a.machine_issues, technicianId: a.technician_id, planId: a.plan_id,
      gapLeader: a.gap_leader,
    })));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/audits', async (req, res) => {
  const body = Array.isArray(req.body) ? req.body : [req.body];
  // Only insert new audits. Rows carrying created_at already exist in the database and are never
  // rewritten (tabs opened before this change still send the whole list).
  const audits = body.filter(a => !a.created_at);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // The server assigns ids, one submission at a time, so two users can't take the same number
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('audits_id'))`);
    const { rows } = await client.query(
      `SELECT COALESCE(MAX(SUBSTRING(id FROM 2)::bigint), 0) AS max FROM audits WHERE id ~ '^A[0-9]+$'`
    );
    let next = Number(rows[0].max);
    const saved = [];
    for (const a of audits) {
      const id = `A${++next}`;
      await client.query(
        `INSERT INTO audits (id, plan_id, date, technician_id, auditeur, superviseur, gap_leader,
          project_id, project_name, line_id, line_name, machine_issues, answers, actions, score, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [id, a.planId || null, a.date, a.technicianId || null, a.auditeur, a.superviseur, a.gapLeader,
          a.projectId, a.projectName, a.lineId, a.lineName,
          JSON.stringify(a.machineIssues || []), JSON.stringify(a.answers || {}), JSON.stringify(a.actions || []),
          a.score || 0, a.status || 'draft']
      );
      saved.push({ ...a, id });
    }
    await client.query('COMMIT');
    res.json(saved);
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('POST /api/audits failed:', e.message);
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

app.delete('/api/audits/:id', async (req, res) => {
  try {
    await pool.query('DELETE FROM audits WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.delete('/api/audits', async (req, res) => {
  try {
    await pool.query('DELETE FROM audits');
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// NOTIFICATIONS
// ============================================================
app.get('/api/notifications', async (req, res) => {
  const { userId } = req.query;
  try {
    const { rows } = await pool.query(
      'SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20',
      [userId]
    );
    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/notifications', async (req, res) => {
  const n = req.body;
  try {
    const { rows } = await pool.query(
      `INSERT INTO notifications (id, user_id, type, title, message, link, is_read, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,false,NOW()) RETURNING *`,
      [n.id || `N${Date.now().toString(36)}`, n.user_id || n.userId, n.type || 'info', n.title, n.message, n.link]
    );
    res.json(rows[0]);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.patch('/api/notifications/:id/read', async (req, res) => {
  try {
    await pool.query('UPDATE notifications SET is_read = true WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.patch('/api/notifications/read-all', async (req, res) => {
  const { userId } = req.query;
  try {
    await pool.query('UPDATE notifications SET is_read = true WHERE user_id = $1 AND is_read = false', [userId]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ============================================================
// ACTIONS — update status within an audit
// ============================================================
app.patch('/api/audits/:id/actions/:actionIdx', async (req, res) => {
  const { status } = req.body;
  try {
    const { rows } = await pool.query('SELECT actions FROM audits WHERE id = $1', [req.params.id]);
    if (!rows.length) return res.status(404).json({ error: 'Audit not found' });
    const actions = rows[0].actions || [];
    if (actions[req.params.actionIdx]) {
      actions[req.params.actionIdx].act = status;
    }
    await pool.query('UPDATE audits SET actions = $2 WHERE id = $1', [req.params.id, JSON.stringify(actions)]);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// SPA fallback — serve index.html for all non-API routes
// Using middleware instead of wildcard to avoid path-to-regexp v8 issues
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  if (req.path === '/api' || req.path === '/api/') return next();
  res.sendFile(path.join(__dirname, 'dist', 'index.html'));
});

// Start
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
