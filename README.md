# Web Dev System

## 学习与活动功能

- 课业支持编辑、删除、查看未提交名单和评分。
- 成绩页展示个人记录及平均分，教师可查看成员成绩统计。
- 日历汇总活动与课业截止日期。
- 首页显示未提交的近期课业和活动。
- 成员管理支持姓名、学号搜索与身份筛选。
- 公告支持编辑、删除和置顶。
- 组长可协助管理活动报名和出席。

删除课业时会同时删除该课业的提交和成绩。

学校 Web Dev 课外小组的学习与活动空间。学生、组长和 Beta 测试成员可以查看公告、参加活动、提交课业、查看评分。教师可以发布公告和活动、管理报名及出席、发布课业、评分和管理成员身份。组长可协助管理活动报名和出席。账号资料与登录会话均保存在 PostgreSQL；所有账号都能验证当前密码后修改姓名和密码。

## 免费部署（Render + Neon）

GitHub 保存代码，Render 免费 Web Service 运行 Node.js，Neon 免费 PostgreSQL 保存账号、网站内容和登录会话。免费 Render 服务闲置后会休眠，唤醒需要一点时间；登录状态保存在 Neon，服务重启后仍可继续使用。

1. 在 [Neon](https://neon.com/) 创建 PostgreSQL 项目，建议选离学校较近的区域。
2. 在 Neon 项目的连接详情中复制 PostgreSQL **pooled connection string**。连接串是密钥，不要贴进 GitHub 或聊天。
3. 在 [Render](https://render.com/) 选择 **New → Web Service**，连接 GitHub 仓库 `yihang9981mc-lang/webdev-system`。
4. 选择 Free 实例，构建命令填 `npm install`，启动命令填 `npm start`。
5. 添加下列环境变量：

   | Key | Value |
   | --- | --- |
   | `NODE_ENV` | `production` |
   | `DATABASE_URL` | Neon 的 pooled connection string |
   | `SESSION_SECRET` | 用 Render 的 Generate 按钮生成随机值 |
   | `INITIAL_TEACHER_ID` | 首位教师注册要使用的学号 |

   不要设置 `DB_FILE` 或 `PORT`。Render 会提供端口，PostgreSQL 数据存于 Neon。

6. 部署完成后，首位教师用 `INITIAL_TEACHER_ID` 对应的学号注册。之后教师可在“成员管理”中设置其他人的身份。

Neon Free 当前每个项目提供 1 GB 数据存储和每月 100 CU-hours 计算额度；Render Free 服务闲置 15 分钟后会休眠，下一次打开会唤醒。免费额度和限制会变化，请以服务商控制台显示为准。

## 本地开发

需要 Node.js 20 或更新版本、Neon PostgreSQL 项目和连接串。在根目录复制 `.env.example` 为 `.env`，设置 `DATABASE_URL`、`SESSION_SECRET` 和 `INITIAL_TEACHER_ID`，然后运行：

```sh
npm install
npm start
```

线上服务会从空数据库开始；本地 `database.db` 不会迁移或上传。注册账号默认是学生。教师可以在“成员管理”中选择教师、组长、Beta 测试或学生身份。已有前教师账号会在服务启动时自动转换为 Beta 测试。所有账号也能在“账号设置”修改姓名和密码。
