// Additional views and controls for the school workspace.
const canManageActivities = role => ['teacher', 'group_leader'].includes(role);
function localDateTime(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function showEditor(title, fields, save) {
  const dialog = document.createElement('dialog');
  dialog.className = 'editor-dialog';
  dialog.innerHTML = `<form><h2>${esc(title)}</h2>${fields}<div class="dialog-actions"><button type="button" class="secondary cancel">取消</button><button>保存</button></div></form>`;
  document.body.append(dialog);
  dialog.querySelector('.cancel').onclick = () => dialog.close();
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.querySelector('form').onsubmit = async e => {
    e.preventDefault();
    try {
      await save(Object.fromEntries(new FormData(e.target)));
      dialog.close();
    } catch (err) { toast(err.message); }
  };
  dialog.showModal();
}
function bindActions(selector, handler) {
  document.querySelectorAll(selector).forEach(el => el.addEventListener('click', () => handler(el)));
}
dashboard = async function(me) {
  const [ns, tasks, events] = await Promise.all([get('/api/notices'), get('/api/assignments'), get('/api/events')]);
  const pending = tasks.filter(a => !a.submitted && new Date(a.due_date) > new Date());
  const upcoming = events.filter(e => new Date(e.starts_at) > new Date()).slice(0, 3);
  shell(me, `<div class="page-head"><h1>欢迎回来，${esc(me.full_name.split(' ')[0])}</h1><p>查看小组的最新消息和近期安排。</p></div>
    <section class="grid stats"><div class="stat"><span>公告</span><strong>${ns.length}</strong></div><div class="stat"><span>全部课业</span><strong>${tasks.length}</strong></div><div class="stat"><span>未提交且未截止</span><strong>${pending.length}</strong></div><div class="stat"><span>我的身份</span><strong style="font-size:20px">${roleLabel(me.role)}</strong></div></section>
    <section class="grid columns"><div class="panel"><div class="panel-head"><h2>最新公告</h2><a class="pill" href="/notices.html">查看全部 →</a></div>
    ${ns.length ? ns.slice(0,4).map(n => `<article class="item"><h3>${n.pinned ? '📌 ' : ''}${esc(n.title)}</h3><p>${esc(n.content)}</p><span class="meta">${date(n.created_at)}</span></article>`).join('') : empty('暂无公告')}</div>
    <div class="panel"><div class="panel-head"><h2>待完成课业</h2><a class="pill" href="/assignments.html">查看 →</a></div>
    ${pending.length ? pending.slice(0,5).map(a => `<article class="item"><h3>${esc(a.title)}</h3><div class="meta">截止 ${date(a.due_date)}</div><a class="button secondary" href="/submit.html?aid=${a.id}">打开任务</a></article>`).join('') : empty('没有未提交的近期课业')}</div>
    <div class="panel"><div class="panel-head"><h2>近期活动</h2><a class="pill" href="/calendar.html">日历 →</a></div>
    ${upcoming.length ? upcoming.map(e => `<article class="item"><h3>${esc(e.title)}</h3><div class="meta">${date(e.starts_at)} · ${esc(e.location || '地点待定')}</div></article>`).join('') : empty('暂无近期活动')}</div></section>`);
};
assignments = async function(me) {
  const list = await get('/api/assignments');
  const teacher = me.role === 'teacher';
  shell(me, `<div class="page-head"><h1>课业任务</h1><p>查看课业、提交状态和成绩。</p></div>
    ${teacher ? `<form id="assignmentForm" class="panel form-card"><h2>创建课业</h2><label>任务标题</label><input name="title" required maxlength="120"><label>任务说明</label><textarea name="description" maxlength="4000"></textarea><label>截止时间</label><input name="due_date" type="datetime-local" required><button>发布课业</button></form>` : ''}
    <section class="panel"><h2>任务列表 <span class="meta">${list.length} 项</span></h2><div class="grid task-grid">
    ${list.length ? list.map(a => `<article class="card"><span class="pill ${new Date(a.due_date)<new Date()?'orange':''}">${new Date(a.due_date)<new Date()?'已截止':'进行中'}</span><h3 style="margin-top:14px">${esc(a.title)}</h3><p class="muted">${esc(a.description || '暂无任务说明')}</p><div class="meta">截止 ${date(a.due_date)}</div>
    ${teacher ? '' : `<div class="pill">我的分数：${a.my_score ?? '?'}/100</div>`}
    <div class="action-row"><a class="button secondary" href="/submit.html?aid=${a.id}">打开任务</a>
    ${teacher ? `<button class="secondary edit-task" data-id="${a.id}">编辑</button><button class="danger delete-task" data-id="${a.id}">删除</button>` : ''}</div></article>`).join('') : empty('还没有发布课业')}</div></section>`);
  document.getElementById('assignmentForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    try { await post('/api/assignments', Object.fromEntries(new FormData(e.target))); toast('课业已发布'); assignments(me); } catch (err) { toast(err.message); }
  });
  bindActions('.edit-task', el => {
    const a = list.find(x => x.id === Number(el.dataset.id));
    showEditor('编辑课业', `<label>标题</label><input name="title" maxlength="120" required value="${esc(a.title)}"><label>说明</label><textarea name="description" maxlength="4000">${esc(a.description || '')}</textarea><label>截止时间</label><input name="due_date" type="datetime-local" required value="${localDateTime(a.due_date)}">`, async data => {
      await post(`/api/assignments/${a.id}/update`, data); toast('课业已更新'); assignments(me);
    });
  });
  bindActions('.delete-task', async el => {
    if (!confirm('删除这项课业会同时删除所有提交和成绩。确定删除？')) return;
    try { await post(`/api/assignments/${el.dataset.id}/delete`, {}); toast('课业已删除'); assignments(me); } catch (err) { toast(err.message); }
  });
};
notices = async function(me) {
  const list = await get('/api/notices'), teacher = me.role === 'teacher';
  shell(me, `<div class="page-head"><h1>通知公告</h1><p>小组的通知和重要提醒。</p></div>
    ${teacher ? `<form id="noticeForm" class="panel form-card"><h2>发布公告</h2><label>标题</label><input name="title" maxlength="100" required><label>内容</label><textarea name="content" maxlength="3000" required></textarea><label>可见范围</label><select name="scope"><option value="all">所有成员</option><option value="teacher_only">仅教师</option></select><button>发布公告</button></form>` : ''}
    <section class="panel"><h2>全部公告</h2>${list.length ? list.map(n => `<article class="item"><div class="row"><h3>${n.pinned?'📌 ':''}${esc(n.title)}</h3><span class="pill">${n.scope==='all'?'全员':'教师'}</span></div><p>${esc(n.content)}</p><div class="meta">${esc(n.creator_name || '教师')} · ${date(n.created_at)}</div>
    ${teacher ? `<div class="action-row"><button class="secondary edit-notice" data-id="${n.id}">编辑</button><button class="secondary pin-notice" data-id="${n.id}">${n.pinned?'取消置顶':'置顶'}</button><button class="danger delete-notice" data-id="${n.id}">删除</button></div>` : ''}</article>`).join('') : empty('暂无公告')}</section>`);
  document.getElementById('noticeForm')?.addEventListener('submit', async e => {
    e.preventDefault(); try { await post('/api/notices', Object.fromEntries(new FormData(e.target))); toast('公告已发布'); notices(me); } catch (err) { toast(err.message); }
  });
  bindActions('.edit-notice', el => {
    const n = list.find(x => x.id === Number(el.dataset.id));
    showEditor('编辑公告', `<label>标题</label><input name="title" required maxlength="100" value="${esc(n.title)}"><label>内容</label><textarea name="content" required maxlength="3000">${esc(n.content)}</textarea><label>可见范围</label><select name="scope"><option value="all" ${n.scope==='all'?'selected':''}>所有成员</option><option value="teacher_only" ${n.scope==='teacher_only'?'selected':''}>仅教师</option></select>`, async data => {
      await post(`/api/notices/${n.id}/update`, {...data, pinned:n.pinned}); toast('公告已更新'); notices(me);
    });
  });
  bindActions('.pin-notice', async el => {
    const n = list.find(x => x.id === Number(el.dataset.id));
    try { await post(`/api/notices/${n.id}/update`, {...n, pinned:!n.pinned}); notices(me); } catch (err) { toast(err.message); }
  });
  bindActions('.delete-notice', async el => {
    if (!confirm('确定删除这条公告？')) return;
    try { await post(`/api/notices/${el.dataset.id}/delete`, {}); toast('公告已删除'); notices(me); } catch (err) { toast(err.message); }
  });
};
async function grades(me) {
  const data = await get('/api/grades');
  shell(me, `<div class="page-head"><h1>我的成绩</h1><p>平均分仅计算已评分的课业。</p></div><section class="grid stats"><div class="stat"><span>平均分</span><strong>${data.average ?? '?'}/100</strong></div><div class="stat"><span>已评分</span><strong>${data.graded}</strong></div></section>
    <section class="panel"><h2>成绩记录</h2>${data.assignments.length ? data.assignments.map(a => `<article class="item"><div class="row" style="justify-content:space-between"><h3>${esc(a.title)}</h3><span class="pill">${a.score ?? '?'}/100</span></div><div class="meta">${a.submit_time ? (a.score === null?'已提交，等待评分':'已评分') : '尚未提交'} · 截止 ${date(a.due_date)}</div></article>`).join('') : empty('暂无课业')}</section>`);
  if (me.role === 'teacher') {
    const members = await get('/api/class-grades');
    const panel = document.createElement('section');
    panel.className = 'panel';
    panel.style.marginTop = '18px';
    panel.innerHTML = `<h2>成员成绩统计</h2><div class="table-wrap"><table><thead><tr><th>姓名</th><th>学号</th><th>已评分</th><th>平均分</th></tr></thead><tbody>${members.map(m=>`<tr><td>${esc(m.full_name)}</td><td>${esc(m.student_id)}</td><td>${m.graded}</td><td>${m.average ?? '?'}/100</td></tr>`).join('')}</tbody></table></div>`;
    document.querySelector('main').append(panel);
  }
}
async function calendar(me) {
  const [tasks, events] = await Promise.all([get('/api/assignments'), get('/api/events')]);
  const entries = [...tasks.map(a => ({title:a.title, when:a.due_date, href:`/submit.html?aid=${a.id}`, type:'课业截止'})), ...events.map(e => ({title:e.title, when:e.starts_at, href:'/activities.html', type:'活动'}))];
  let month = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  function draw() {
    const year = month.getFullYear(), m = month.getMonth(), days = new Date(year,m+1,0).getDate(), offset = (month.getDay()+6)%7;
    const cells = Array.from({length:offset+days}, (_,i) => {
      if (i<offset) return '<div class="calendar-day blank"></div>';
      const day = i-offset+1;
      const items = entries.filter(e => {const d=new Date(e.when); return d.getFullYear()===year && d.getMonth()===m && d.getDate()===day;});
      return `<div class="calendar-day"><strong>${day}</strong>${items.map(e => `<a href="${e.href}" class="calendar-entry">${e.type} · ${esc(e.title)}</a>`).join('')}</div>`;
    }).join('');
    shell(me, `<div class="page-head"><h1>活动与课业日历</h1><p>日期按你的设备时区显示。</p></div><section class="panel"><div class="panel-head"><button class="secondary" id="prevMonth">上月</button><h2 style="margin:0">${year} 年 ${m+1} 月</h2><button class="secondary" id="nextMonth">下月</button></div><div class="calendar-grid">${['一','二','三','四','五','六','日'].map(d=>`<div class="calendar-label">周${d}</div>`).join('')}${cells}</div></section>`);
    document.getElementById('prevMonth').onclick = () => { month = new Date(year,m-1,1); draw(); };
    document.getElementById('nextMonth').onclick = () => { month = new Date(year,m+1,1); draw(); };
  }
  draw();
}
const originalSubmission = submission;
const originalActivities = activities;
activities = async function(me) {
  await originalActivities(me);
  if (!canManageActivities(me.role)) return;
  document.querySelectorAll('.event-card').forEach(card => {
    const id = card.querySelector('.rsvp-toggle').dataset.eventId;
    const button = document.createElement('button');
    button.className = 'secondary';
    button.textContent = '管理报名';
    card.append(button);
    button.onclick = async () => {
      try {
        const members = await get(`/api/events/${id}/registration-list`);
        showEditor('管理活动报名', `<label>选择成员</label><select name="user_id" required>${members.map(m=>`<option value="${m.id}">${esc(m.full_name)} · ${esc(m.student_id)} · ${m.registered?'已报名':'未报名'}</option>`).join('')}</select><label>报名状态</label><select name="registered"><option value="true">已报名</option><option value="false">取消报名</option></select>`, async data => {
          await post(`/api/events/${id}/manage-registration`, {user_id:Number(data.user_id), registered:data.registered==='true'});
          toast('报名已更新'); activities(me);
        });
      } catch (err) { toast(err.message); }
    };
  });
};
submission = async function(me) {
  await originalSubmission(me);
  if (me.role !== 'teacher') return;
  const aid = new URLSearchParams(location.search).get('aid');
  const roster = await get(`/api/assignment-roster/${aid}`);
  const missing = roster.filter(r => !r.submission_id);
  const section = document.createElement('section');
  section.className = 'panel';
  section.style.marginTop = '18px';
  section.innerHTML = `<h2>提交情况</h2><p class="meta">已提交 ${roster.length-missing.length} / ${roster.length} 人</p><details><summary>未提交名单（${missing.length}）</summary>${missing.map(r=>`<p>${esc(r.full_name)} · ${esc(r.student_id)}</p>`).join('') || '全部已提交'}</details>`;
  document.querySelector('main').append(section);
};
const originalAdmin = admin;
admin = async function(me) {
  await originalAdmin(me);
  if (me.role !== 'teacher') return;
  const description = document.querySelector('.page-head p');
  if (description) description.textContent = '管理教师、组长、Beta 测试和学生身份。组长可以协助管理活动报名和出席。';
  const table = document.querySelector('main table');
  if (!table) return;
  const filters = document.createElement('div');
  filters.className = 'form-grid';
  filters.innerHTML = '<div><label>搜索姓名或学号</label><input id="memberSearch" placeholder="输入姓名或学号"></div><div><label>筛选身份</label><select id="memberRole"><option value="">全部身份</option><option value="teacher">教师</option><option value="group_leader">组长</option><option value="beta_tester">Beta 测试</option><option value="student">学生</option></select></div>';
  table.parentElement.before(filters);
  const filter = () => {
    const q = filters.querySelector('input').value.trim().toLowerCase(), role = filters.querySelector('select').value;
    table.querySelectorAll('tbody tr').forEach(row => {
      const cells = row.cells, currentRole = cells[3].querySelector('select').value;
      row.hidden = !(`${cells[0].textContent} ${cells[1].textContent}`.toLowerCase().includes(q) && (!role || role === currentRole));
    });
  };
  filters.querySelector('input').oninput = filter;
  filters.querySelector('select').onchange = filter;
};
