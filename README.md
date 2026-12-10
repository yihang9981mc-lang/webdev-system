# WebDev Club

学校 Web Dev 课外小组的学习与活动空间。学生可以查看公告和课业、提交作品、查看评分并联系组员；教师可以发布公告和课业、评分及管理成员身份。所有账号都能在“账号设置”验证当前密码后修改姓名和密码。

## 本地启动

1. 安装 Node.js 20 或更新版本。
2. 安装依赖：`npm install`
3. 在项目根目录创建 `.env`：

   ```env
   PORT=3000
   DB_FILE=./database.db
   SESSION_SECRET=换成一段随机且保密的长字符串
   INITIAL_TEACHER_ID=教师的学号
   ```

4. 启动：`npm start`，然后访问 `http://localhost:3000`。
5. 先用 `INITIAL_TEACHER_ID` 对应的学号注册账号。启动时系统会把这个账号设为教师；部署环境请设置随机的 `SESSION_SECRET`，并保护好环境变量。

注册账号默认是学生。教师可以在“成员管理”页面分配教师或学生身份。教师可通过“账号设置”修改自己的姓名和密码。数据库文件会保存在 `DB_FILE` 指定位置。
