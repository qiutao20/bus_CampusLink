# 校区通勤最近一班

这是一个用于查询一号院、科大佳园、三号院之间最近一班通勤车的小网页，前端样式和交互参照 `bus_public`。

数据来源为本目录下的 `shuttle_schedules.xlsx`，当前已纳入：

- 8号线
- 2号线
- 气海班车
- 系统班车
- 理学院班车
- 空天班车

## 规则

- 一号院上车：显示发往三号院的班次。
- 科大佳园上车：显示 2 号线发往三号院的班次。
- 三号院（去往科大佳园）：显示 2 号线及全部去往一号院的班次；除 2 号线、8 号线外，显示醒目的“乘车时请提醒司机科大佳园有下”。
- 三号院（去往一号院）：显示原有发往一号院的班次。
- 2号线在工作日及调休上班日开行，法定节假日停运；科大佳园发车时间为 07:05、07:20、14:00，三号院返回科大佳园为 12:05、17:35。普通周六另有科大佳园 → 三号院 07:23 一班；周六若为调休上班日，则按工作日班次运行。
- 8号线按周一至周四、周五、周六、周日运行表匹配。
- 8号线发车地点：一号院为主楼旁，三号院为系统楼东侧。
- 气海班车、系统班车、理学院班车、空天班车作为学院班车处理，仅周一至周五开行。
- 所有线路一视同仁，按上车点发车时间排序，最近的班次排在最前。
- 官方放假日期（包含连休日）所有线路停运；调休上班日统一按周一班次运行，包含学院班车。
- 已导入 2026 年全部 33 个放假日和 6 个调休上班日，依据[国务院办公厅通知（国办发明电〔2025〕7号）](https://www.beijing.gov.cn/fuwu/bmfw/sy/jrts/202511/t20251104_4258838.html)。例如 2026-09-20 按周一运行。
- 截至 2026-09-20 未查到 2027 年官方放假调休通知，`app.js` 中将该年标记为 `pending`，未导入预测日期。未覆盖年份暂按普通星期显示，并提示“节假日安排待更新，仅供参考”。官方通知公布后，补充 `HOLIDAY_CALENDARS` 对应年份的日期并将 `status` 改为 `official`，同时更新应用及 Service Worker 版本。
- 查询只显示所选日期内、查询时间起尚未发车的班次；当天停运或末班车已过时显示无可乘班次。其他日期可通过手动时间查询。

手动查询使用日期与 00–23 小时、00–59 分钟选择器，固定显示 24 小时制。查询结果不再提供乘车意向按钮和提示。

日期规则回归测试：`node --test tests/calendar.test.cjs`。

这是纯静态页面，直接打开 `index.html` 即可使用；通过 HTTP 部署时会注册 `sw.js`，支持作为 PWA 添加到主屏幕。

## 访问量与乘车需求统计

前端默认向 `./api/analytics` 写入匿名统计：

- 打开页面：写入一条访问记录，并在页面底部显示累计访问量。
- 点击“查询车次”：写入一条乘车需求，包含上车点、目标点、查询时间和匹配班次。
- 前端会在当前浏览器 `localStorage` 里生成匿名用户 ID，用于区分用户池和统计首末次使用时间；如果浏览器限制本地存储，会用同站点 cookie 和当前页面内存兜底。
- 同时记录设备类型、浏览器类型、操作系统类型和访问方式等粗分类环境信息，不保存原始 User-Agent。
- 不主动保存姓名、联系方式、IP 或 User-Agent。
- `stats.html`：查看匿名聚合统计，包括总访问、总需求、乘车意向、访问/查询趋势、每日活跃用户趋势、用户池、上车点、线路、小时、日期和热门班次；用户池支持按首次/最后使用及访问/查询次数升降序排列，并支持最近 7 天、最近 1 个月或自选时间范围以及按时间段导出 Excel。

统计接口：

- `POST /api/analytics`：写入访问、需求或乘车意向事件。
- `GET /api/analytics`：返回总访问量、总需求量和乘车意向数。
- `GET /api/analytics?summary=demands&days=30&start=YYYY-MM-DD&end=YYYY-MM-DD&startAt=...&endAt=...`：返回后台页使用的聚合统计和逐日趋势；日期参数由后台页按本地时区生成。
- `GET /api/analytics?export=analytics&start=YYYY-MM-DD&end=YYYY-MM-DD&startAt=...&endAt=...`：返回后台页导出 Excel 所需的原始访问、查询、乘车意向和用户池数据，必须设置并携带 `ANALYTICS_ADMIN_TOKEN`。
- `DELETE /api/analytics`：后台数据管理接口，可清空统计或删除保留期之前的数据，必须设置并携带 `ANALYTICS_ADMIN_TOKEN`。

如果在 Cloudflare Pages 环境变量中设置了 `ANALYTICS_ADMIN_TOKEN`，聚合统计接口会要求请求头 `X-Analytics-Token`，`stats.html` 会把你输入的 token 保存在当前浏览器的 `localStorage` 中。

正式上线前清除测试数据：

1. 确认 Cloudflare Pages 已设置 `ANALYTICS_ADMIN_TOKEN` 并重新部署。
2. 打开 `/stats` 或 `/stats.html`。
3. 在“后台 Token”中输入 token。
4. 在“数据管理”里选择“访问、需求和乘车意向”，点击“清空所选数据”，按提示输入确认文字。

也可以在 Cloudflare D1 控制台手动执行：

```sql
DELETE FROM visits;
DELETE FROM demands;
DELETE FROM ride_choices;
DELETE FROM analytics_users;
DELETE FROM sqlite_sequence WHERE name IN ('visits', 'demands', 'ride_choices');
```

## 乘车意向

乘车意向选择在正式版中默认开启。用户查询后，可直接在“最近一班”卡片或“后面几班”列表中选择准备乘坐的班次；选择结果用于分析实际乘车需求、优化班车运行安排。改选时只保留最终选择。

后台可在 `stats.html` 的“乘车意向”区域查看，Excel 导出中也会新增“乘车意向”工作表。

## Cloudflare Pages 免费部署步骤

推荐使用 Cloudflare Pages + Pages Functions + D1。GitHub Pages 只能托管静态页面，不能直接写入统计数据库。

> 注意：不要在 Cloudflare 的 Worker 构建里使用 `npx wrangler deploy` 部署本仓库。本项目的后端接口使用 `functions/api/analytics.js`，这是 Cloudflare Pages Functions 目录约定；`npx wrangler deploy` 会按 Worker 项目处理，容易出现 “A Worker named ... already exists” 或接口没有被部署的问题。

### 1. 准备 GitHub 仓库

1. 在 GitHub 新建仓库，例如 `bus-CampusLink`。
2. 把本目录所有文件上传到仓库根目录，至少需要包含：
   - `index.html`
   - `app.js`
   - `styles.css`
   - `stats.html`
   - `stats.js`
   - `functions/api/analytics.js`
   - `manifest.webmanifest`
   - `icon.svg`

### 2. 创建 Cloudflare Pages 项目

1. 登录 Cloudflare。
2. 进入 `Workers & Pages`。
3. 选择 `Create` -> `Pages` -> `Connect to Git`。
4. 选择刚才的 GitHub 仓库。
5. 构建设置：
   - Framework preset: `None`
   - Build command: 留空
   - Build output directory: `.`
6. 点击部署。

如果你已经创建成了 Worker 项目，并且日志里出现：

```text
Executing user deploy command: npx wrangler deploy
✘ [ERROR] A Worker named "buscampuslink" already exists
```

解决方式是重新创建或切换到 Pages 项目：

1. 进入 `Workers & Pages`。
2. 选择 `Create` -> `Pages` -> `Connect to Git`，选择这个 GitHub 仓库。
3. 构建设置保持 `Framework preset: None`、`Build command: 留空`、`Build output directory: .`。
4. 不要把部署命令设置为 `npx wrangler deploy`。

如果当前 Cloudflare 界面强制要求填写 `Deploy command`，请把默认的 `npx wrangler deploy` 改成：

```bash
npx wrangler pages deploy . --project-name buscampuslink
```

### 3. 创建 D1 数据库并绑定

1. 在 Cloudflare 控制台进入 `Storage & Databases` -> `D1 SQL Database`。
2. 创建数据库，名称建议：`bus-campuslink-analytics`。
3. 回到 Pages 项目，进入 `Settings` -> `Bindings`。
4. 添加 D1 binding：
   - Variable name: `CAMPUSLINK_DB`
   - D1 database: 选择 `bus-campuslink-analytics`
5. 保存后重新部署一次 Pages 项目。

数据库表不需要手动创建。第一次访问 `/api/analytics` 时，`functions/api/analytics.js` 会自动建表。

### 4. 设置后台 Token

建议设置，避免任何人都能打开统计页看数据：

1. 在 Pages 项目进入 `Settings` -> `Environment variables`。
2. 添加变量：
   - Name: `ANALYTICS_ADMIN_TOKEN`
   - Value: 自己生成一串长随机字符
3. 保存后重新部署一次。
4. 打开 `/stats.html`，在“后台 Token”里填这串字符后刷新。

本地可用下面命令生成 token：

```bash
openssl rand -hex 24
```

### 5. 绑定你的域名

建议用子域名，例如：

```text
nudtbus.online
```

原因是 Cloudflare Pages 的自定义域名通常绑定到一个完整域名或子域名，不适合只绑定到 `qiutao20.online/bus_CampusLink` 这样的路径。

操作步骤：

1. 在 Pages 项目进入 `Custom domains`。
2. 选择 `Set up a domain`。
3. 输入 `nudtbus.online`。
4. 如果 `qiutao20.online` 的 DNS 已经在 Cloudflare，Cloudflare 会自动帮你添加 CNAME。
5. 如果 DNS 不在 Cloudflare，按页面提示到域名服务商处添加 CNAME，或者把 `qiutao20.online` 的 nameserver 切到 Cloudflare。

部署完成后：

- 查询页：`https://nudtbus.online/`
- 统计页：`https://nudtbus.online/stats.html`
