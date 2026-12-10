require('dotenv').config();
const express = require('express');
const bcrypt = require('bcrypt');
const session = require('express-session');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const app = express();
const PORT = process.env.PORT || 3000;
const db = new sqlite3.Database(path.resolve(process.env.DB_FILE || './database.db'), err => {
  if (err) console.error('数据库打开失败：', err.message);
  else console.log('成功连接 SQLite');
});
app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: false, limit: '32kb' }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'development-only-change-this-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 24 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, 'public')));

db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, student_id TEXT NOT NULL UNIQUE, full_name TEXT NOT NULL, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'student', is_active INTEGER DEFAULT 1, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  db.run(`CREATE TABLE IF NOT EXISTS notices (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, content TEXT NOT NULL, scope TEXT NOT NULL DEFAULT 'all', creator_id INTEGER, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  db.run(`CREATE TABLE IF NOT EXISTS assignments (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT, due_date DATETIME NOT NULL, creator_id INTEGER, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  db.run(`CREATE TABLE IF NOT EXISTS submissions (id INTEGER PRIMARY KEY AUTOINCREMENT, assignment_id INTEGER, user_id INTEGER, submit_time DATETIME DEFAULT CURRENT_TIMESTAMP, file_url TEXT, score INTEGER NULL, is_late INTEGER DEFAULT 0, UNIQUE(assignment_id,user_id))`);
  db.run(`CREATE TABLE IF NOT EXISTS chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, sender_id INTEGER, receiver_id INTEGER, content TEXT NOT NULL, sent_at DATETIME DEFAULT CURRENT_TIMESTAMP, is_read INTEGER DEFAULT 0)`);
  if (process.env.INITIAL_TEACHER_ID) {
    db.run('UPDATE users SET role = \'teacher\' WHERE student_id = ?', [process.env.INITIAL_TEACHER_ID], err => {
      if (err) console.error('初始化教师账号失败：', err.message);
    });
  }
});

function fail(res, status, error) { return res.status(status).json({ error }); }
function requireLogin(req, res, next) {
  if (!req.session.user) return fail(res, 401, '请先登录');
  db.get('SELECT id, student_id, full_name, role, is_active FROM users WHERE id = ?', [req.session.user.id], (err, user) => {
    if (err) return fail(res, 500, '无法验证登录状态');
    if (!user || !user.is_active) { req.session.destroy(() => {}); return fail(res, 401, '账号不可用，请联系老师'); }
    req.session.user = { id: user.id, student_id: user.student_id, full_name: user.full_name, role: user.role };
    next();
  });
}
function requireTeacher(req, res, next) {
  requireLogin(req, res, () => req.session.user.role === 'teacher' ? next() : fail(res, 403, '需要教师权限'));
}
function text(value, max) { return typeof value === 'string' ? value.trim().slice(0, max) : ''; }
function respond(res, error, data) { if (error) return fail(res, 500, '数据库操作失败'); return res.json(data); }

app.post('/register', async (req, res) => {
  const full_name = text(req.body.full_name, 80);
  const student_id = text(req.body.student_id, 40);
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!full_name || !student_id || password.length < 8) return res.status(400).send('请填写姓名和学号，密码至少 8 个字符。<a href="/register.html">返回</a>');
  try {
    const hash = await bcrypt.hash(password, 10);
    const role = process.env.INITIAL_TEACHER_ID && student_id === process.env.INITIAL_TEACHER_ID ? 'teacher' : 'student';
    db.run('INSERT INTO users (full_name, student_id, password_hash, role) VALUES (?,?,?,?)', [full_name, student_id, hash, role], err => {
      if (err) return res.status(409).send('注册失败：学号可能已被使用。<a href="/register.html">返回</a>');
      res.redirect('/login.html');
    });
  } catch { res.status(500).send('注册暂时无法完成，请稍后再试。'); }
});

app.post('/login', (req, res) => {
  const student_id = text(req.body.student_id, 40);
  db.get('SELECT * FROM users WHERE student_id = ? AND is_active = 1', [student_id], async (err, user) => {
    if (err) return res.status(500).send('登录暂时无法完成。');
    if (!user || !(await bcrypt.compare(String(req.body.password || ''), user.password_hash))) return res.status(401).send('学号或密码不正确。<a href="/login.html">返回登录</a>');
    req.session.regenerate(sessionErr => {
      if (sessionErr) return res.status(500).send('登录暂时无法完成。');
      req.session.user = { id: user.id, student_id: user.student_id, full_name: user.full_name, role: user.role };
      res.redirect('/index.html');
    });
  });
});
app.get('/logout', (req, res) => req.session.destroy(() => res.redirect('/login.html')));

app.get('/api/me', requireLogin, (req, res) => res.json(req.session.user));
app.post('/api/account', requireLogin, (req, res) => {
  const current_password = String(req.body.current_password || '');
  const new_password = String(req.body.new_password || '');
  const full_name = text(req.body.full_name, 80);
  if (new_password && new_password.length < 8) return fail(res, 400, '新密码至少需要 8 个字符');
  if (!full_name && !new_password) return fail(res, 400, '请填写要更新的姓名或新密码');
  db.get('SELECT password_hash FROM users WHERE id=?', [req.session.user.id], async (e, row) => {
    if (e) return respond(res, e);
    if (!row || !(await bcrypt.compare(current_password, row.password_hash))) return fail(res, 403, '当前密码不正确');
    try {
      const password_hash = new_password ? await bcrypt.hash(new_password, 10) : row.password_hash;
      const updatedName = full_name || req.session.user.full_name;
      db.run('UPDATE users SET full_name=?, password_hash=? WHERE id=?', [updatedName, password_hash, req.session.user.id], function(err) {
        if (err) return respond(res, err);
        req.session.user.full_name = updatedName;
        res.json({ ok: true, full_name: updatedName });
      });
    } catch { fail(res, 500, '账号更新失败，请稍后重试'); }
  });
});
app.get('/api/notices', requireLogin, (req, res) => {
  const where = req.session.user.role === 'teacher' ? '' : "WHERE notices.scope = 'all'";
  db.all(`SELECT notices.*, users.full_name AS creator_name FROM notices LEFT JOIN users ON notices.creator_id = users.id ${where} ORDER BY notices.created_at DESC`, [], (e, rows) => respond(res, e, rows));
});
app.post('/api/notices', requireTeacher, (req, res) => {
  const title = text(req.body.title, 100), content = text(req.body.content, 3000);
  const scope = req.body.scope === 'teacher_only' ? 'teacher_only' : 'all';
  if (!title || !content) return fail(res, 400, '标题和内容不能为空');
  db.run('INSERT INTO notices (title,content,scope,creator_id) VALUES (?,?,?,?)', [title, content, scope, req.session.user.id], function(e) { if (e) return respond(res, e); res.status(201).json({ id: this.lastID }); });
});

app.get('/api/assignments', requireLogin, (req, res) => db.all('SELECT assignments.*, users.full_name AS teacher_name FROM assignments LEFT JOIN users ON assignments.creator_id=users.id ORDER BY due_date ASC', [], (e, rows) => respond(res, e, rows)));
app.get('/api/assignments/:aid', requireLogin, (req, res) => db.get('SELECT assignments.*, users.full_name AS teacher_name FROM assignments LEFT JOIN users ON assignments.creator_id=users.id WHERE assignments.id=?', [req.params.aid], (e, row) => e ? respond(res, e) : row ? res.json(row) : fail(res, 404, '找不到这项课业')));
app.post('/api/assignments', requireTeacher, (req, res) => {
  const title = text(req.body.title, 120), description = text(req.body.description, 4000), due_date = text(req.body.due_date, 40);
  if (!title || !due_date || Number.isNaN(Date.parse(due_date))) return fail(res, 400, '请填写标题和有效的截止时间');
  db.run('INSERT INTO assignments (title,description,due_date,creator_id) VALUES (?,?,?,?)', [title, description, new Date(due_date).toISOString(), req.session.user.id], function(e) { if (e) return respond(res, e); res.status(201).json({ id: this.lastID }); });
});
app.get('/api/submissions/:aid', requireLogin, (req, res) => {
  if (req.session.user.role === 'teacher') db.all('SELECT submissions.*,users.full_name,users.student_id FROM submissions LEFT JOIN users ON submissions.user_id=users.id WHERE assignment_id=? ORDER BY submit_time DESC', [req.params.aid], (e, rows) => respond(res, e, rows));
  else db.get('SELECT * FROM submissions WHERE assignment_id=? AND user_id=?', [req.params.aid, req.session.user.id], (e, row) => e ? respond(res, e) : res.json(row || null));
});
app.post('/api/submissions', requireLogin, (req, res) => {
  const assignment_id = Number(req.body.assignment_id), content = text(req.body.content, 5000);
  if (!Number.isInteger(assignment_id) || assignment_id < 1 || !content) return fail(res, 400, '请填写作品内容或链接');
  db.get('SELECT due_date FROM assignments WHERE id=?', [assignment_id], (e, assignment) => {
    if (e) return respond(res, e); if (!assignment) return fail(res, 404, '找不到这项课业');
    db.run('INSERT INTO submissions (assignment_id,user_id,file_url,is_late) VALUES (?,?,?,?)', [assignment_id, req.session.user.id, content, Date.now() > Date.parse(assignment.due_date) ? 1 : 0], function(err) {
      if (err) return fail(res, 409, '你已经提交过这份课业'); res.status(201).json({ id: this.lastID });
    });
  });
});
app.post('/api/score', requireTeacher, (req, res) => {
  const id = Number(req.body.submission_id), score = Number(req.body.score);
  if (!Number.isInteger(id) || !Number.isInteger(score) || score < 0 || score > 100) return fail(res, 400, '评分须为 0 到 100 的整数');
  db.run('UPDATE submissions SET score=? WHERE id=?', [score, id], function(e) { if (e) return respond(res, e); if (!this.changes) return fail(res, 404, '找不到提交记录'); res.json({ ok: true }); });
});

app.get('/api/users', requireLogin, (req, res) => db.all('SELECT id,full_name,student_id,role FROM users WHERE is_active=1 ORDER BY role DESC,full_name', [], (e, rows) => respond(res, e, rows)));
app.get('/api/chat/:otherId', requireLogin, (req, res) => {
  const myId = req.session.user.id, otherId = Number(req.params.otherId);
  if (!Number.isInteger(otherId) || otherId === myId) return fail(res, 400, '聊天对象无效');
  db.all(`SELECT chat_messages.*,sender.full_name AS sender_name FROM chat_messages LEFT JOIN users sender ON chat_messages.sender_id=sender.id WHERE (sender_id=? AND receiver_id=?) OR (sender_id=? AND receiver_id=?) ORDER BY sent_at ASC LIMIT 500`, [myId, otherId, otherId, myId], (e, rows) => respond(res, e, rows));
});
app.post('/api/chat', requireLogin, (req, res) => {
  const receiver_id = Number(req.body.receiver_id), content = text(req.body.content, 2000);
  if (!Number.isInteger(receiver_id) || receiver_id === req.session.user.id || !content) return fail(res, 400, '请选择成员并输入消息');
  db.get('SELECT id FROM users WHERE id=? AND is_active=1', [receiver_id], (e, user) => {
    if (e) return respond(res, e); if (!user) return fail(res, 404, '找不到这个成员');
    db.run('INSERT INTO chat_messages (sender_id,receiver_id,content) VALUES (?,?,?)', [req.session.user.id, receiver_id, content], function(err) { if (err) return respond(res, err); res.status(201).json({ id: this.lastID }); });
  });
});
app.get('/api/admin/users', requireTeacher, (req, res) => db.all('SELECT id,full_name,student_id,role FROM users WHERE is_active=1 ORDER BY role DESC,full_name', [], (e, rows) => respond(res, e, rows)));
app.post('/api/admin/set-role', requireTeacher, (req, res) => {
  const user_id = Number(req.body.user_id), role = req.body.role;
  if (!Number.isInteger(user_id) || !['student', 'teacher'].includes(role)) return fail(res, 400, '身份资料无效');
  if (user_id === req.session.user.id && role !== 'teacher') return fail(res, 400, '不能移除自己的教师身份');
  db.run('UPDATE users SET role=? WHERE id=?', [role, user_id], function(e) { if (e) return respond(res, e); if (!this.changes) return fail(res, 404, '找不到成员'); res.json({ ok: true }); });
});

app.use((err, req, res, next) => { console.error(err); fail(res, 500, '服务器暂时无法处理请求'); });
app.listen(PORT, () => console.log(`网站运行：http://localhost:${PORT}`));
