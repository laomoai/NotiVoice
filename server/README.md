# NotiVoice · 2.2.0

每套部署属于一个人，可连接多台 Mac。Web 管理连接、通知、AI 与设备，Mac 负责播放。本包不含第三方密钥、用户数据库或在线服务。请勿把登录密码分享给互不信任的用户。

## 先在本机体验

在解压后的 server 目录运行以下命令。推荐 Node.js 24，运行时不需要 npm 安装依赖。

```sh
node init.mjs
node --env-file=.env start.mjs
```

首次初始化只需运行一次，已有 .env 时跳过。打开 [本地最新通知](http://127.0.0.1:3418/)，首次输入自己的邮箱两次，用该目录 .env 里的 WEB_PASSWORD 绑定并登录。Node 会优先使用已导出的同名环境变量，请确认没有继承其他服务的配置。

1. 在「我的连接」选择 Webhook，生成一个地址。在「处理预览」核对原文和播报，在「发送测试通知」确认实际写入。没有连接 Mac 时状态停在待接收。
2. 打开「最新通知」可查看原文和设备回执。已接收表示消息已保存到 Mac，只有播放完成回调后才显示已播报。多台设备中任一台成功即可改变汇总结果，展开回执查看已上报的设备。
3. 127.0.0.1 只允许本机使用。本机测试直接从网页连接 Mac。其他电脑和远程平台仍需使用可访问的 HTTPS 域名。

## VPS 安装

准备域名、HTTPS 反向代理、Docker Compose v2 和 OpenSSL。进入 server 目录。先将示例域名替换为自己的域名。禁止把 .env、数据卷、备份和 Webhook URL 提交到代码仓库或写进访问日志。

```sh
./install.sh https://notify.example.org
```

首次安装自动生成 .env，已有配置直接运行 ./install.sh。若要预设邮箱，首次先运行 ./prepare.sh https://notify.example.org，编辑 .env 后运行 ./install.sh。容器仅绑定宿主机回环端口 3418。使用已有反向代理转发至 127.0.0.1:3418，保留原始 Host。可参考 [Caddy 示例](Caddyfile.example)，请勿覆盖其他站点。PUBLIC_ORIGIN 必须精确等于浏览器地址的协议与域名，不带末尾斜线、路径或查询参数。端口冲突可设置 LOCAL_PORT 并同步调整代理。

检查外部 HTTPS 首页和 /healthz。后者验证服务和数据库读取，不验证第三方服务。浏览器登录时使用 WEB_PASSWORD。API_TOKEN 只提供给受信任的程序。MODEL_STORAGE_KEY 用于加密网页填写的模型密钥，需要随 .env 单独安全备份。正式使用时登录后可在「设置 → 账号与安全」修改网页密码，成功后所有网页会话失效。初始 WEB_PASSWORD 仅在从未修改密码时有效；API 凭证仍须由部署者单独管理。设备、Webhook 和 MCP 须分别在网页撤销或轮换。

## 登录与连接 Mac

首次登录将邮箱绑定到数据库。邮箱是登录名，初始密码来自 WEB_PASSWORD，不会发送验证码。可在首次启动前设置 OWNER_EMAIL 来预先指定邮箱。已绑定时请保持配置与数据库一致。没有公开注册或跨实例账号。已登录所有者可用当前密码设置至少16字符的新密码（最多128字符、需两次一致）；成功后仅保存随机盐与scrypt哈希，所有网页会话失效，需重新登录，不会撤销设备或变更连接、通知及AI配置。部署 WEB_PASSWORD 仍为启动配置，但第一次网页改密码后不再用于登录；不能通过编辑环境变量覆盖已保存的所有者密码。无公开密码重置入口。

可选 Google 登录。在自己的 Google OAuth 网页应用中登记回调地址 https://notify.example.org/auth/google/callback，替换为实际域名。在 .env 中同时设置 GOOGLE_CLIENT_ID 和 GOOGLE_CLIENT_SECRET 后重建容器。仅向已绑定邮箱的实例显示入口，只允许对应的已验证 Gmail 或由 Google 托管的组织账号。密码登录始终可用。

1. 安装并打开 NotiVoice Next。在同一台 Mac 的浏览器登录网站，进入「我的设备」，点击「连接 Mac」。
2. 允许浏览器打开应用，核对弹窗中的网站地址并确认。链接只能用一次，60 秒过期。重新点击或退出网页会使未使用的链接失效。不要转发链接。
3. 从网页发送测试通知。连接前的历史只在网页回看。换机后在「我的设备」撤销原设备。断开后本机已有记录仍然保留。

从 2.0 升级请保留原 .env 和数据卷，首次登录绑定邮箱。Mac 2.1 使用新的钥匙串条目，需要从网页重新连接，再撤销旧设备。早期客户端的本机队列不会自动迁入。请先确认旧队列已播放完，避免同时运行两个客户端。

默认无密钥时用 macOS 系统语音。若配置 Fish Audio，播报内容会发送到该服务，探测模型和试听有可能计费。保留 s2.1-pro-free 作为历史候选，不承诺免费或可用。音色 2 和 3 缺省时回退到音色 1。暂停会停止拉取，恢复后可补拉。静音允许收件但不排入自动播报。跟随专注需要系统授权和共享专注状态，离线或休眠期间无法读取完整的系统专注历史。运行时段按应用内所示时区，起止相同为全天。

## 接入方式

V2.2.0 的「设置」统一管理音色目录，当前可调用 1–3，4–32 只可登记/命名，尚不可用于播报。生成的 Webhook/MCP curl 文档显示实际可用参数；本版客户端支持时段/中美假期静音，不暂停接收，不积压补播。

- **Webhook**。每个来源创建一个地址。向 /h/{secret} 发送纯文本、表单或 JSON。不同品种可以共用。优先提取备注，六种常见行情条件在本地中文改写，未知格式保留。未提供品种时不会推断。用可选 external_id 实现同源幂等。新连接支持可选的顶层 voice（JSON 整数 1/2/3；表单值 1/2/3）指定本条音色，省略使用统一全局默认（既有连接在目录激活前仍保持原默认设置）；无效值或别名 voice_slot / voiceSlot 返回 400，嵌套正文不会覆盖音色。重试保留首次音色（HTTP 响应头 X-NotiVoice-Voice-Slot；原 JSON 回执字段不变），不按正文猜测事件编号。整个请求不超过 8192 字节，最终播报不超过 1000 字符。
- **MCP**。从单独的 MCP 入口创建连接。在支持 Streamable HTTP 与 Bearer 的客户端中分别填写 /mcp 完整地址和独立令牌。工具 notify 接受 text、可选 event_id（非空字符串，最长128字符）和可选 voice（整数1/2/3）；省略 voice 用统一全局默认（既有连接在目录激活前仍保持原默认设置），非法值返回 -32602，同一事件重试保留首次音色。成功的 structuredContent 返回 id、seq、voice_slot、duplicate。仅允许发送通知，不开放查询、设备管理或其他工具。当前不提供 OAuth，不能直接适配仅接受 OAuth 的客户端。MCP 公网默认未发布；经部署者确认精确反代路由、安全验证后设 PUBLIC_MCP_ENABLED=1，真实公网工具回执及设备播放验收后才设 PUBLIC_MCP_VERIFIED=1。撤回公网路由应同步关闭两项。
- **连接范围**。当前新产品仅 Webhook 和 MCP；不提供邮件收发功能。历史数据库中的旧记录仅保留以支持安全回滚，不在新连接中继续启用。
- **HTTP API**。使用 Authorization 头传递 Bearer 和 API_TOKEN。POST /api/notifications 接受 JSON，例如 {"text":"会议开始","voice_slot":2}。GET /api/notifications?after=0&limit=50 增量读取。POST /api/notifications/ack 接受 device_id、message_id、event_id、status。status 为 received 或 played。旧别名 /api/post 和 /api/play 保留。
- **AI**。设置页提供 OpenAI、DeepSeek、Gemini、千问及 Kimi 的服务器内置 HTTPS 端点与可选地区，模型可选择建议 ID 或手工填写。只支持预设服务商，不接收任意 URL。密钥由服务端加密保存并绑定供应商、地域与接口；切换目的地后须重新为各来源启用 AI。各服务商和区域独立保存加密 Key、模型与测试回执；已保存 Key 不需重复填写，仅主动更新时重新录入。保存/测试不切换当前 AI，明确「设为当前」才激活；删除当前配置关闭 AI，不自动选择其他配置。测试只在用户明确触发时发送固定无敏测试语句，不读取或播报通知。切换目的地会撤销原来源 AI 授权。亦可由部署者用 AI_URL、AI_KEY、AI_MODEL 固定接口，网页不覆盖部署密钥。按来源开启自动兜底改写，与智能简报分离；手工智能简报须选择渠道与时间范围（最多31天），自动预览匹配条数、模型地址和实际最多20条；可展开查看与实际模型请求一致的系统提示词与过滤后用户资料，页面内点击「开始 AI 分析」即授权本次请求，无额外确认弹窗。授权一次有效、两分钟内使用，不自动开启来源AI改写；旧客户端的历史简报请求只产生本地摘要。未开启自动改写、未配置模型或异常均本地规则/原文退化。MCP发送通知并不依赖此AI设置。敏感词过滤有局限，不要把密码、账户恢复信息或密钥接入自动播报。智能简报中的回答需要核对原文。

## 运维和恢复

默认不自动删除数据。明确设置 RETENTION_DAYS 为 1 至 3650 会在启动及每日自动清理服务端过期通知、回执和邮件任务，不清除设备本地历史。先完成一份备份。建议独立监控 /healthz、磁盘空间和 HTTPS 证书有效期，检查容器是否健康。单实例按连接限速，登录限速在反向代理后可能共用同一个计数器。

```sh
./backup.sh
docker compose ps
```

备份脚本生成 SQLite 快照并校验完整性，存放在 server/backups 中。备份包含消息和地址凭证，须在可信位置加密保存。升级前保留当前版本的代码、.env、快照和原有数据卷。始终用同一 Compose 项目名复用数据卷，避免误开空库。禁止用 down -v 进行升级。

恢复演练应先选用另一个目录和空数据库。安装 Node.js 24 后可在 server 目录运行如下命令，文件名替换为实际备份。恢复程序拒绝覆盖已有文件。

```sh
node maintenance.mjs verify backups/snapshot.sqlite
node maintenance.mjs restore backups/snapshot.sqlite restored.sqlite
DB_PATH=restored.sqlite node --env-file=.env start.mjs
```

正式回滚时先停止写入，切回备份对应的程序版本和配置，将验证成功的快照放入全新的数据卷并确保 node 用户拥有读写权限。**网页修改密码后，所有回滚必须先通过所有者凭据不降级门：**以已核验的当前停止写入备份、目标快照、目标程序实际 sessions.mjs（已独立验证制品SHA）运行 `node password-rollback-check.mjs CURRENT_BACKUP TARGET_BACKUP TARGET_SOURCE/sessions.mjs`。非零退出即阻断，绝不启动或切换旧程序；首次修改前无持久密码行可按原流程回滚。修改后必须使用支持 OWNER_PASSWORD_SCHEMA=1 的认证实现且目标快照所含盐/哈希/revision与当前完全一致；旧二进制不认识新哈希表，会恢复旧WEB_PASSWORD，所以禁止直接降级。旧快照密码行缺失/版本不同也禁止恢复为正式，须使用保留当前认证数据的兼容修复版本和核验后的快照。此检查不会启动服务、修改数据库或打印凭据。 多服务商配置上线后还应安装独立的 `profile-rollback-check.mjs` 启动门：用当前数据库与实际目标 server 源目录执行只读验证。旧单配置二进制只能在尚未保存任何多配置记录时启动；即使唯一配置当前正在使用，旧写入也可能使其成为无法保护的非当前密钥。因此一旦有保存记录，必须使用识别多配置及全密钥过滤的兼容版本。同一新版运行时可通过 `AI_PROFILE_MANAGEMENT_DISABLED=1` 暂停配置写入与连接测试，保留现有配置及全密钥过滤；移除该开关即恢复管理，不另造旧后端分支。保留其加密数据，不以旧快照覆盖；旧版本期间发生的单配置写入会使前滚安全停用 AI，须明确重新录入确认。先用临时端口测试登录、来源、历史和回执，再切换反代，保留原卷。恢复旧快照可能重新启用曾经撤销的地址与令牌，须重新核对权限。

## 开发验证

仓库根目录运行 node --test server/test/*.test.mjs。mac 目录运行 swift test。HTTPS 专项与设备真实连通验证应在独立预览环境执行；测试使用临时证书及临时数据库，不修改系统信任。打包执行 bash scripts/package-next.sh。本版验收摘要见 [更新日志](../CHANGELOG.md)。

## V1.1.4 替换兼容门（旧 OpenMarket / 管理入口）

- 旧 OpenMarket 地址 `/api/hooks/openmarket/<WEBHOOK_TOKEN>` 保持不变。部署者通过受保护配置显式沿用原独立 `WEBHOOK_TOKEN`（16–128位 URL 安全字符）；未配置时始终 401，不能用 `API_TOKEN`、`WEB_PASSWORD` 或新连接令牌替代。配置与 Web/API/已有连接密钥相同将拒绝启动。勿打印旧地址、在反代访问日志保留含密钥路径、或把密钥写入任何文档。
- 旧入口保持 V1 已使用的纯文本、表单、JSON/nested note 与顶层数组首个有效消息；固定 `source=openmarket`，payload 指定音色和优先级，缺省 1/normal，旧格式无法识别音色按 V1 缺省。旧成功与重投均 HTTP 200、保留 `id/seq/created_at/voice_slot/text`（重复返回 `duplicate:true` 和原音色，不重写正文）。无效 JSON 对象/数组、空内容、超 8192 字节和隐私内容均明确拒绝；保留旧入口1000字符截断，新增 `/h` 的规则与限制不变。
- 若将同一 OpenMarket 接入迁至新 `/h/<secret>`，先通过新版已授权管理页面创建该 webhook 连接，并将其稳定 UUID 配置为 `OPENMARKET_APP_ID`，对应当前数据卷中已有的 `kind=webhook` 连接；错误绑定拒绝启动。不按名称或调用方提交的 `source` 推断绑定。旧 URL 的授权、来源/音色与新通道自身音色/静音/处理设置分开。同一个有效 `external_id` 在 `openmarket` 与指定 `hook/<id>`（含受信旧API的 openmarket 来源）间由同一 SQLite 写事务去重；先提交的一行保持原正文、音色、来源和回执。不同 app 的相同 ID 不合并；同文字不同 ID 是不同事件。若已迁移旧库里同一个授权范围存在多个同ID记录，明确409，禁止自动删除或挑选其一。无 `external_id` 的消息不能证明重投，保持逐条记录，不用文本哈希猜。**切换期间 OpenMarket 只能配置一个通知目标 URL**；跨路去重是安全网，不是开启双路复制的理由。
- V1 管理书签 `/admin` 打开新版登录页面（与 `/` 同一受保护应用壳）。独立 `OWNER_EMAIL` 与 `WEB_PASSWORD` 登录/Google 规则不变；不自动沿用旧 `ADMIN_TOKEN`，不授予 API、Webhook、旧管理 bearer 访问新版管理会话的权力。旧 `/api/admin/*` 仍不可用：若有实际外部管理脚本依赖，先列明并核独立迁移合同，不开放旧清空/绕过接口。

### 正式替换前的硬门（在隔离副本执行，禁止向当前生产数据库写入）

1. 先保留原Worker/域名配置、原应用和可恢复旧数据；经独立授权取得一致的 V1 D1 导出，并导入**隔离 SQLite 旧副本**。将该副本复制/迁移为**另一个新服务副本**，初始化新版表、保留完整旧原值与审计，不运行任何正式消息或清理。预览阶段 `RETENTION_DAYS=0`。不得仅比较行数或为通过测试无提示删除记录。
2. 在上述两份已核验隔离文件执行只读兼容门（标记是操作者已核实的外部条件，不能当作脚本自行证明）。此程序核完整性、messages/device_receipts/ack_events/原有admin_audit逐表顺序原值指纹、旧/新授权范围重复组数；只输出计数和是否一致，不打印消息、事件ID或密钥。

```sh
node compat-check.mjs /path/to/isolated-old.sqlite /path/to/isolated-new.sqlite \
  --isolated-copies --backup-verified --single-webhook-destination \
  --old-mac-stopped --old-queue-drained --no-secret-path-logs --target-config-verified \
  --bound-app-id <EXPLICIT_OPENMARKET_APP_UUID>
```

不迁至新 `/h` 命名连接时可省略 `--bound-app-id`，旧 URL 独立提供兼容；若将新旧通道视为同一来源则必须明确绑定。脚本失败时不能替换生产：处理差异后重新验证，保留原数据。正式值由授权部署流程安全设置，禁止在命令/聊天/日志粘贴真实密钥。

3. 新服务预览使用与正式相同构建，验证原域名路径、旧 API token 的 POST/GET/ACK 与配对设备、独立 OpenMarket token 的 200/去重、旧 `/admin` 新登录、安全反代。停用原服务写入与旧 Mac 客户端（确认本地旧队列确实已播完）后才切换域名/配对新版。多设备每台各自收同一行，不能以服务端去重断言同物理Mac同时运行两播放器不会重复播报。新旧服务同时接受同一URL或DNS分流期间避免双写，预览只用合成消息。
4. 任何回滚要先停止新写入，保护新增消息/回执并比较版本与数据，再恢复原路由/原程序。不要用旧快照覆盖新版已接收数据，不要在两个正式服务之间并行广播。原服务器与原Mac保留可恢复版本，在独立验收通过前不删。

### 发布版本与兼容

Web 运行版本以当前服务端随构建打包的 `server/VERSION` 为唯一来源；网页认证状态和 MCP initialize 使用同一读取值。Mac 使用本端 `mac/NEXT_VERSION` 生成 Info.plist（`NVVersion`、`CFBundleShortVersionString`、实际 build），菜单与设置从实际运行 Bundle 读取。Web 和 Mac 跨端功能共享 major.minor 版本线，小修补丁各端独立递增。候选明确 -rc.N，不等同正式验收；兼容性只根据协议、能力与真实验收判断，不强制版本字符串相等。
