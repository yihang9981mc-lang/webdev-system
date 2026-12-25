module.exports = function registerFeatures(app, { pool, requireLogin, requireTeacher, activityManager, asyncRoute, fail, text }) {
  app.get('/api/events/:eventId/registration-list', activityManager, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(`SELECT u.id,u.full_name,u.student_id,COALESCE(p.registered,FALSE) AS registered
      FROM users u LEFT JOIN event_participants p ON p.user_id=u.id AND p.event_id=$1
      WHERE u.is_active=TRUE ORDER BY u.full_name`, [req.params.eventId]);
    res.json(rows);
  }));
  app.post('/api/events/:eventId/manage-registration', activityManager, asyncRoute(async (req, res) => {
    const userId = Number(req.body.user_id), registered = req.body.registered;
    if (!Number.isInteger(userId) || typeof registered !== 'boolean') return fail(res, 400, '报名资料无效');
    const result = await pool.query(`INSERT INTO event_participants(event_id,user_id,registered,attended)
      SELECT e.id,u.id,$3,FALSE FROM events e CROSS JOIN users u WHERE e.id=$1 AND u.id=$2 AND u.is_active=TRUE
      ON CONFLICT(event_id,user_id) DO UPDATE SET registered=EXCLUDED.registered,
      attended=CASE WHEN EXCLUDED.registered THEN event_participants.attended ELSE FALSE END`, [req.params.eventId,userId,registered]);
    if (!result.rowCount) return fail(res, 404, '找不到活动或成员');
    res.json({ ok: true });
  }));
  app.post('/api/assignments/:aid/update', requireTeacher, asyncRoute(async (req, res) => {
    const title = text(req.body.title, 120), description = text(req.body.description, 4000);
    const due = new Date(req.body.due_date);
    if (!title || !req.body.due_date || Number.isNaN(due.getTime())) return fail(res, 400, '请填写标题和有效的截止时间');
    const result = await pool.query('UPDATE assignments SET title=$1,description=$2,due_date=$3 WHERE id=$4', [title, description, due, req.params.aid]);
    if (!result.rowCount) return fail(res, 404, '找不到课业');
    res.json({ ok: true });
  }));
  app.post('/api/assignments/:aid/delete', requireTeacher, asyncRoute(async (req, res) => {
    const result = await pool.query('DELETE FROM assignments WHERE id=$1', [req.params.aid]);
    if (!result.rowCount) return fail(res, 404, '找不到课业');
    res.json({ ok: true });
  }));
  app.get('/api/assignment-roster/:aid', requireTeacher, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(`SELECT u.id,u.full_name,u.student_id,u.role,s.id AS submission_id,s.score,s.is_late,s.submit_time
      FROM users u LEFT JOIN submissions s ON s.user_id=u.id AND s.assignment_id=$1
      WHERE u.is_active=TRUE AND u.role <> 'teacher' ORDER BY u.full_name`, [req.params.aid]);
    res.json(rows);
  }));
  app.get('/api/grades', requireLogin, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(`SELECT a.id,a.title,a.due_date,s.score,s.submit_time,s.is_late
      FROM assignments a LEFT JOIN submissions s ON s.assignment_id=a.id AND s.user_id=$1
      ORDER BY a.due_date DESC`, [req.session.user.id]);
    const scores = rows.filter(r => r.score !== null).map(r => r.score);
    res.json({ assignments: rows, graded: scores.length, average: scores.length ? Math.round(scores.reduce((a,b) => a+b, 0) / scores.length * 10) / 10 : null });
  }));
  app.get('/api/class-grades', requireTeacher, asyncRoute(async (req, res) => {
    const { rows } = await pool.query(`SELECT u.id,u.full_name,u.student_id,COUNT(s.score)::int AS graded,
      ROUND(AVG(s.score),1)::float AS average FROM users u
      LEFT JOIN submissions s ON s.user_id=u.id
      WHERE u.is_active=TRUE AND u.role <> 'teacher'
      GROUP BY u.id ORDER BY u.full_name`);
    res.json(rows);
  }));
  app.post('/api/notices/:id/update', requireTeacher, asyncRoute(async (req, res) => {
    const title = text(req.body.title, 100), content = text(req.body.content, 3000);
    const scope = req.body.scope === 'teacher_only' ? 'teacher_only' : 'all';
    if (!title || !content) return fail(res, 400, '标题和内容不能为空');
    const result = await pool.query('UPDATE notices SET title=$1,content=$2,scope=$3,pinned=$4 WHERE id=$5', [title, content, scope, req.body.pinned === true, req.params.id]);
    if (!result.rowCount) return fail(res, 404, '找不到公告');
    res.json({ ok: true });
  }));
  app.post('/api/notices/:id/delete', requireTeacher, asyncRoute(async (req, res) => {
    const result = await pool.query('DELETE FROM notices WHERE id=$1', [req.params.id]);
    if (!result.rowCount) return fail(res, 404, '找不到公告');
    res.json({ ok: true });
  }));
};
