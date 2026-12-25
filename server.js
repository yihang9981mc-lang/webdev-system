require('dotenv').config();
const express = require('express');
const bcrypt = require('bcryptjs');
const session = require('express-session');
const path = require('path');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;
const sessionSecret = process.env.SESSION_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'local-development-secret-change-me');
if (!sessionSecret) throw new Error('Set SESSION_SECRET before starting in production.');
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to a PostgreSQL connection string.');

const databaseUrl = new URL(process.env.DATABASE_URL);
if (databaseUrl.searchParams.get('sslmode') === 'require') databaseUrl.searchParams.set('sslmode', 'verify-full');

const pool = new Pool({
  connectionString: databaseUrl.toString(),
  max: 3,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000
});

class PgSessionStore extends session.Store {
  async get(sid, callback) {
    try {
      const { rows } = await pool.query('SELECT sess FROM web_sessions WHERE sid=$1 AND expire > NOW()', [sid]);
      callback(null, rows[0]?.sess || null);
    } catch (error) { callback(error); }
  }
  async set(sid, sess, callback = () => {}) {
    try {
      const expires = sess.cookie?.expires ? new Date(sess.cookie.expires) : new Date(Date.now() + (Number(sess.cookie?.maxAge) || 7 * 24 * 60 * 60 * 1000));
      await pool.query('INSERT INTO web_sessions (sid,sess,expire) VALUES ($1,$2,$3) ON CONFLICT (sid) DO UPDATE SET sess=EXCLUDED.sess, expire=EXCLUDED.expire', [sid, JSON.stringify(sess), expires]);
      callback(null);
    } catch (error) { callback(error); }
  }
  async touch(sid, sess, callback = () => {}) {
    try {
      const expires = sess.cookie?.expires ? new Date(sess.cookie.expires) : new Date(Date.now() + (Number(sess.cookie?.maxAge) || 7 * 24 * 60 * 60 * 1000));
      await pool.query('UPDATE web_sessions SET expire=$2 WHERE sid=$1', [sid, expires]);
      callback(null);
    } catch (error) { callback(error); }
  }
  async destroy(sid, callback = () => {}) {
    try { await pool.query('DELETE FROM web_sessions WHERE sid=$1', [sid]); callback(null); }
    catch (error) { callback(error); }
  }
}

app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: false, limit: '32kb' }));
app.use(session({
  secret: sessionSecret,
  store: new PgSessionStore(),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 24 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, 'public')));

async function initializeDatabase() {
  await pool.query(`CREATE TABLE IF NOT EXISTS web_sessions (
    sid TEXT PRIMARY KEY,
    sess JSONB NOT NULL,
    expire TIMESTAMPTZ NOT NULL
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS web_sessions_expire_idx ON web_sessions(expire)');
  await pool.query('DELETE FROM web_sessions WHERE expire <= NOW()');
  await pool.query(`CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    student_id TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student','teacher','group_leader','beta_tester')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  const roleClient = await pool.connect();
  try {
    await roleClient.query('BEGIN');
    await roleClient.query('ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check');
    await roleClient.query("UPDATE users SET role='beta_tester' WHERE role='former_teacher'");
    await roleClient.query("ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('student','teacher','group_leader','beta_tester'))");
    await roleClient.query('COMMIT');
  } catch (error) {
    await roleClient.query('ROLLBACK');
    throw error;
  } finally {
    roleClient.release();
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS notices (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all','teacher_only')),
    creator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS assignments (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    due_date TIMESTAMPTZ NOT NULL,
    creator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS events (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    starts_at TIMESTAMPTZ NOT NULL,
    location TEXT NOT NULL DEFAULT '',
    creator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS event_participants (
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    registered BOOLEAN NOT NULL DEFAULT TRUE,
    attended BOOLEAN NOT NULL DEFAULT FALSE,
    registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY(event_id,user_id)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS submissions (
    id SERIAL PRIMARY KEY,
    assignment_id INTEGER NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    submit_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    file_url TEXT NOT NULL,
    score INTEGER CHECK (score IS NULL OR (score >= 0 AND score <= 100)),
    is_late BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE(assignment_id,user_id)
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS chat_messages (
    id SERIAL PRIMARY KEY,
    sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    receiver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    is_read BOOLEAN NOT NULL DEFAULT FALSE
  )`);
  if (process.env.INITIAL_TEACHER_ID) {
    await pool.query("UPDATE users SET role = 'teacher' WHERE student_id = $1", [process.env.INITIAL_TEACHER_ID]);
  }
}

const fail = (res, status, error) => res.status(status).json({ error });
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

const requireLogin = asyncRoute(async (req, res, next) => {
  if (!req.session.user) return fail(res, 401, '请先登录');
  const { rows } = await pool.query('SELECT id, student_id, full_name, role, is_active FROM users WHERE id = $1', [req.session.user.id]);
  const user = rows[0];
  if (!user || !user.is_active) {
    req.session.destroy(() => {});
    return fail(res, 401, '账号不可用，请联系老师');
  }
  req.session.user = { id: user.id, student_id: user.student_id, full_name: user.full_name, role: user.role };
  next();
});
const requireTeacher = (req, res, next) => requireLogin(req, res, () => req.session.user.role === 'teacher' ? next() : fail(res, 403, '需要教师权限'));

app.get('/healthz', (req, res) => res.json({ ok: true }));
app.post('/register', asyncRoute(async (req, res) => {
  const full_name = text(req.body.full_name, 80);
  const student_id = text(req.body.student_id, 40);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!full_name || !student_id || password.length < 8) return res.status(400).send('请填写姓名和学号，密码至少 8 个字符。<a href="/register.html">返回</a>');
  const password_hash = await bcrypt.hash(password, 10);
  const role = process.env.INITIAL_TEACHER_ID && student_id === process.env.INITIAL_TEACHER_ID ? 'teacher' : 'student';
  try {
    await pool.query('INSERT INTO users (full_name,student_id,password_hash,role) VALUES ($1,$2,$3,$4)', [full_name, student_id, password_hash, role]);
  } catch (e) {
    if (e.code === '23505') return res.status(409).send('注册失败：学号可能已被使用。<a href="/register.html">返回</a>');
    throw e;
  }
  res.redirect('/login.html');
}));

app.post('/login', asyncRoute(async (req, res) => {
  const student_id = text(req.body.student_id, 40);
  const { rows } = await pool.query('SELECT * FROM users WHERE student_id = $1 AND is_active = TRUE', [student_id]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(String(req.body.password || ''), user.password_hash))) return res.status(401).send('学号或密码不正确。<a href="/login.html">返回登录</a>');
  req.session.regenerate(err => {
    if (err) return res.status(500).send('登录暂时无法完成。');
    req.session.user = { id: user.id, student_id: user.student_id, full_name: user.full_name, role: user.role };
    res.redirect('/index.html');
  });
}));
app.get('/logout', (req, res) => req.session.destroy(() => res.redirect('/login.html')));

app.get('/api/me', requireLogin, (req, res) => res.json(req.session.user));
app.post('/api/account', requireLogin, asyncRoute(async (req, res) => {
  const current_password = String(req.body.current_password || '');
  const new_password = String(req.body.new_password || '');
  const full_name = text(req.body.full_name, 80);
  if (new_password && new_password.length < 8) return fail(res, 400, '新密码至少需要 8 个字符');
  if (!full_name && !new_password) return fail(res, 400, '请填写要更新的姓名或新密码');
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE id=$1', [req.session.user.id]);
  if (!rows[0] || !(await bcrypt.compare(current_password, rows[0].password_hash))) return fail(res, 403, '当前密码不正确');
  const password_hash = new_password ? await bcrypt.hash(new_password, 10) : rows[0].password_hash;
  const updatedName = full_name || req.session.user.full_name;
  await pool.query('UPDATE users SET full_name=$1, password_hash=$2 WHERE id=$3', [updatedName, password_hash, req.session.user.id]);
  req.session.user.full_name = updatedName;
  res.json({ ok: true, full_name: updatedName });
}));

app.get('/api/notices', requireLogin, asyncRoute(async (req, res) => {
  const where = req.session.user.role === 'teacher' ? '' : "WHERE notices.scope = 'all'";
  const { rows } = await pool.query(`SELECT notices.*, users.full_name AS creator_name FROM notices LEFT JOIN users ON notices.creator_id=users.id ${where} ORDER BY notices.created_at DESC`);
  res.json(rows);
}));
app.post('/api/notices', requireTeacher, asyncRoute(async (req, res) => {
  const title = text(req.body.title, 100), content = text(req.body.content, 3000);
  const scope = req.body.scope === 'teacher_only' ? 'teacher_only' : 'all';
  if (!title || !content) return fail(res, 400, '标题和内容不能为空');
  const { rows } = await pool.query('INSERT INTO notices (title,content,scope,creator_id) VALUES ($1,$2,$3,$4) RETURNING id', [title, content, scope, req.session.user.id]);
  res.status(201).json(rows[0]);
}));

app.get('/api/assignments', requireLogin, asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT assignments.*,users.full_name AS teacher_name FROM assignments LEFT JOIN users ON assignments.creator_id=users.id ORDER BY due_date ASC');
  res.json(rows);
}));
app.get('/api/assignments/:aid', requireLogin, asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT assignments.*,users.full_name AS teacher_name FROM assignments LEFT JOIN users ON assignments.creator_id=users.id WHERE assignments.id=$1', [req.params.aid]);
  if (!rows[0]) return fail(res, 404, '找不到这项课业');
  res.json(rows[0]);
}));
app.post('/api/assignments', requireTeacher, asyncRoute(async (req, res) => {
  const title = text(req.body.title, 120), description = text(req.body.description, 4000), due_date = text(req.body.due_date, 40);
  if (!title || !due_date || Number.isNaN(Date.parse(due_date))) return fail(res, 400, '请填写标题和有效的截止时间');
  const { rows } = await pool.query('INSERT INTO assignments (title,description,due_date,creator_id) VALUES ($1,$2,$3,$4) RETURNING id', [title, description, new Date(due_date), req.session.user.id]);
  res.status(201).json(rows[0]);
}));
app.get('/api/events', requireLogin, asyncRoute(async (req, res) => {
  const { rows } = await pool.query(`SELECT e.*, users.full_name AS teacher_name,
    (SELECT COUNT(*)::int FROM event_participants ep WHERE ep.event_id=e.id AND ep.registered=TRUE) AS attendee_count,
    COALESCE((SELECT ep.registered FROM event_participants ep WHERE ep.event_id=e.id AND ep.user_id=$1),FALSE) AS registered
    FROM events e LEFT JOIN users ON e.creator_id=users.id ORDER BY e.starts_at ASC`, [req.session.user.id]);
  res.json(rows);
}));
app.post('/api/events', requireTeacher, asyncRoute(async (req, res) => {
  const title = text(req.body.title, 120), description = text(req.body.description, 3000);
  const location = text(req.body.location, 160), starts_at = text(req.body.starts_at, 40);
  if (!title || !starts_at || Number.isNaN(Date.parse(starts_at))) return fail(res, 400, '请填写活动名称和有效的活动时间');
  const { rows } = await pool.query('INSERT INTO events (title,description,starts_at,location,creator_id) VALUES ($1,$2,$3,$4,$5) RETURNING id', [title, description, new Date(starts_at), location, req.session.user.id]);
  res.status(201).json(rows[0]);
}));
app.post('/api/events/:eventId/rsvp', requireLogin, asyncRoute(async (req, res) => {
  const eventId = Number(req.params.eventId), registered = req.body.registered;
  if (!Number.isInteger(eventId) || typeof registered !== 'boolean') return fail(res, 400, '活动报名资料无效');
  const { rows: events } = await pool.query('SELECT starts_at FROM events WHERE id=$1', [eventId]);
  if (!events[0]) return fail(res, 404, '找不到这个活动');
  if (new Date(events[0].starts_at).getTime() <= Date.now()) return fail(res, 400, '活动开始后不能再修改报名');
  await pool.query(`INSERT INTO event_participants (event_id,user_id,registered,attended) VALUES ($1,$2,$3,FALSE)
    ON CONFLICT(event_id,user_id) DO UPDATE SET registered=EXCLUDED.registered,
      attended=CASE WHEN EXCLUDED.registered THEN event_participants.attended ELSE FALSE END`, [eventId, req.session.user.id, registered]);
  res.json({ ok: true, registered });
}));
app.get('/api/events/:eventId/participants', requireTeacher, asyncRoute(async (req, res) => {
  const eventId = Number(req.params.eventId);
  if (!Number.isInteger(eventId)) return fail(res, 400, '活动编号无效');
  const { rows } = await pool.query(`SELECT users.id AS user_id,users.full_name,users.student_id,ep.attended
    FROM event_participants ep JOIN users ON users.id=ep.user_id
    WHERE ep.event_id=$1 AND ep.registered=TRUE ORDER BY users.full_name`, [eventId]);
  res.json(rows);
}));
app.post('/api/events/:eventId/attendance', requireTeacher, asyncRoute(async (req, res) => {
  const eventId = Number(req.params.eventId), userId = Number(req.body.user_id), attended = req.body.attended;
  if (!Number.isInteger(eventId) || !Number.isInteger(userId) || typeof attended !== 'boolean') return fail(res, 400, '出席资料无效');
  const result = await pool.query('UPDATE event_participants SET attended=$1 WHERE event_id=$2 AND user_id=$3 AND registered=TRUE', [attended, eventId, userId]);
  if (!result.rowCount) return fail(res, 404, '找不到这位报名成员');
  res.json({ ok: true });
}));
app.get('/api/submissions/:aid', requireLogin, asyncRoute(async (req, res) => {
  if (req.session.user.role === 'teacher') {
    const { rows } = await pool.query('SELECT submissions.*,users.full_name,users.student_id FROM submissions LEFT JOIN users ON submissions.user_id=users.id WHERE assignment_id=$1 ORDER BY submit_time DESC', [req.params.aid]);
    return res.json(rows);
  }
  const { rows } = await pool.query('SELECT * FROM submissions WHERE assignment_id=$1 AND user_id=$2', [req.params.aid, req.session.user.id]);
  res.json(rows[0] || null);
}));
app.post('/api/submissions', requireLogin, asyncRoute(async (req, res) => {
  const assignment_id = Number(req.body.assignment_id), content = text(req.body.content, 5000);
  if (!Number.isInteger(assignment_id) || assignment_id < 1 || !content) return fail(res, 400, '请填写作品内容或链接');
  const { rows } = await pool.query('SELECT due_date FROM assignments WHERE id=$1', [assignment_id]);
  if (!rows[0]) return fail(res, 404, '找不到这项课业');
  try {
    const result = await pool.query('INSERT INTO submissions (assignment_id,user_id,file_url,is_late) VALUES ($1,$2,$3,$4) RETURNING id', [assignment_id, req.session.user.id, content, Date.now() > new Date(rows[0].due_date).getTime()]);
    res.status(201).json(result.rows[0]);
  } catch (e) {
    if (e.code === '23505') return fail(res, 409, '你已经提交过这份课业');
    throw e;
  }
}));
app.post('/api/score', requireTeacher, asyncRoute(async (req, res) => {
  const id = Number(req.body.submission_id), score = Number(req.body.score);
  if (!Number.isInteger(id) || !Number.isInteger(score) || score < 0 || score > 100) return fail(res, 400, '评分须为 0 到 100 的整数');
  const result = await pool.query('UPDATE submissions SET score=$1 WHERE id=$2', [score, id]);
  if (!result.rowCount) return fail(res, 404, '找不到提交记录');
  res.json({ ok: true });
}));

app.get('/api/users', requireLogin, asyncRoute(async (req, res) => {
  const { rows } = await pool.query("SELECT id,full_name,student_id,role FROM users WHERE is_active=TRUE ORDER BY CASE role WHEN 'teacher' THEN 1 WHEN 'group_leader' THEN 2 WHEN 'beta_tester' THEN 3 ELSE 4 END,full_name");
  res.json(rows);
}));
app.get('/api/chat/:otherId', requireLogin, asyncRoute(async (req, res) => {
  const myId = req.session.user.id, otherId = Number(req.params.otherId);
  if (!Number.isInteger(otherId) || otherId === myId) return fail(res, 400, '聊天对象无效');
  const { rows } = await pool.query(`SELECT chat_messages.*,sender.full_name AS sender_name FROM chat_messages LEFT JOIN users sender ON chat_messages.sender_id=sender.id WHERE (sender_id=$1 AND receiver_id=$2) OR (sender_id=$2 AND receiver_id=$1) ORDER BY sent_at ASC LIMIT 500`, [myId, otherId]);
  res.json(rows);
}));
app.post('/api/chat', requireLogin, asyncRoute(async (req, res) => {
  const receiver_id = Number(req.body.receiver_id), content = text(req.body.content, 2000);
  if (!Number.isInteger(receiver_id) || receiver_id === req.session.user.id || !content) return fail(res, 400, '请选择成员并输入消息');
  const { rows: users } = await pool.query('SELECT id FROM users WHERE id=$1 AND is_active=TRUE', [receiver_id]);
  if (!users[0]) return fail(res, 404, '找不到这个成员');
  const { rows } = await pool.query('INSERT INTO chat_messages (sender_id,receiver_id,content) VALUES ($1,$2,$3) RETURNING id', [req.session.user.id, receiver_id, content]);
  res.status(201).json(rows[0]);
}));
app.get('/api/admin/users', requireTeacher, asyncRoute(async (req, res) => {
  const { rows } = await pool.query("SELECT id,full_name,student_id,role FROM users WHERE is_active=TRUE ORDER BY CASE role WHEN 'teacher' THEN 1 WHEN 'group_leader' THEN 2 WHEN 'beta_tester' THEN 3 ELSE 4 END,full_name");
  res.json(rows);
}));
app.post('/api/admin/set-role', requireTeacher, asyncRoute(async (req, res) => {
  const user_id = Number(req.body.user_id), role = req.body.role;
  if (!Number.isInteger(user_id) || !['student','teacher','group_leader','beta_tester'].includes(role)) return fail(res, 400, '身份资料无效');
  if (user_id === req.session.user.id && role !== 'teacher') return fail(res, 400, '不能移除自己的教师身份');
  const result = await pool.query('UPDATE users SET role=$1 WHERE id=$2', [role, user_id]);
  if (!result.rowCount) return fail(res, 404, '找不到成员');
  res.json({ ok: true });
}));

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return next(err);
  res.status(500).json({ error: '服务器暂时无法处理请求' });
});

initializeDatabase().then(() => {
  app.listen(PORT, () => console.log(`网站运行：http://localhost:${PORT}`));
}).catch(err => {
  console.error('数据库初始化失败：', err.message);
  process.exit(1);
});
