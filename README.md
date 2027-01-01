# NotiVoice · NV

**当前正式版：V2.2.0（Web + macOS）**

NotiVoice 是一款自托管通知与语音播报工具。将不同应用、自动化脚本与 AI 智能体的通知集中到 Web 后台，通过 Mac 客户端及时收听。每套部署由一位所有者管理，可连接多台 Mac。

[下载最新版本](https://github.com/laomoai/NotiVoice/releases/latest) · [安装与运维](server/README.md) · [更新日志](CHANGELOG.md) · [MIT License](LICENSE)

## 界面预览（V2.2.0）

以下为实际界面截图，使用虚构演示数据，不含真实账号或通知。

**Web · 最新通知**

![Web 最新通知](docs/screenshots/web-inbox.png)

**macOS · 菜单栏通知与语音播放**

<p align="center"><img src="docs/screenshots/mac-menu-light.png" alt="Mac 浅色菜单栏" width="350"> <img src="docs/screenshots/mac-menu-dark.png" alt="Mac 深色菜单栏" width="350"></p>

<details>
<summary>查看更多 Web 功能截图：规则库、统一音色和接入文档</summary>

**规则库**

![Web 规则库](docs/screenshots/web-rules.png)

**统一音色目录**

![Web 音色目录](docs/screenshots/web-voices.png)

**使用文档**

![Web 使用文档](docs/screenshots/web-usage.png)

</details>

## 核心功能

| 功能 | 说明 |
|---|---|
| 最新通知 | 查看原文、处理结果和设备接收/播放回执 |
| 我的连接 | 独立 Webhook 与远程 MCP 连接，支持测试与 curl 示例 |
| 规则库 | 多套可编辑规则，支持自然语言生成规则与预览 |
| 智能简报 | 按连接和时间范围筛选，独立 AI 分析，展开查看实际输入 |
| 音色管理 | 统一管理音色编号、名称及默认音色；可按事件选择音色 |
| 静音 | 按时段、中国大陆或美国假期静音；继续接收，不补播静音期通知 |

## 快速开始

### 1. 启动服务端

需要 Node.js 24（内置 SQLite）。本地体验：

~~~sh
cd server
node init.mjs
node --env-file=.env start.mjs
~~~

访问 http://127.0.0.1:3418/，首次使用自己的邮箱和本地 .env 中的 Web 登录密码。

VPS 部署需要 Docker Compose v2、OpenSSL、自己的 HTTPS 域名及反向代理：

~~~sh
cd server
./install.sh https://notify.example.org
~~~

将示例域名换成自己的域名，代理至回环端口 3418。远程 MCP 须由部署者完成 HTTPS 路由与权限设置后启用。详见[部署、备份与恢复](server/README.md)。

### 2. 安装 Mac 客户端

在 Releases 下载 Apple Silicon（arm64）ZIP，解压并将 NotiVoice Next.app 移至「应用程序」。此制品使用本地临时签名，未经过 Apple 公证；macOS 可能要求用户在系统设置确认来源。也可自行从源码构建。

在同一台 Mac 的浏览器登录自己的服务端，进入「我的设备」点击「连接 Mac」，核对地址并确认配对。

### 3. 接入通知

Webhook 面向应用和脚本；MCP 面向支持 Streamable HTTP 的智能体，仅提供 notify 能力。分别创建连接，使用自己的地址与令牌。网页独立「使用文档」提供与实际配置一致的完整 curl 示例。

~~~sh
curl -X POST 'https://notify.example.org/h/YOUR_WEBHOOK_SECRET' \
  -H 'Content-Type: application/json' \
  -d '{"text":"一条测试通知","external_id":"demo-001","voice":1}'
~~~

external_id 为调用方的事件编号，同来源同事件的重试保留原通知，新事件使用新编号。MCP 对应 event_id。voice 可选：统一音色目录激活后省略使用全局默认；既有连接未激活前保留旧默认。当前仅 1、2、3 可调用，4–32 仅登记及命名。Fish Audio Key 和音色参考配置由 Mac 本地管理。

## 技术与构建

- Web：Node.js 24 + SQLite，原生 Web UI，单实例、自托管。
- Mac：Swift / SwiftUI，Apple Silicon，支持系统语音和可选 Fish Audio。
- 版本：server/VERSION、mac/NEXT_VERSION 为各端实际版本来源；共享 major.minor，补丁号独立。
- 旧版 Cloudflare/D1 代码及根目录 VERSION 保留为历史兼容资料，不是 V2 部署入口。

~~~sh
node --test server/test/*.test.mjs
(cd mac && swift test)
bash scripts/package-next.sh
~~~

## 安全与数据

请勿提交或公开 .env、连接地址和令牌、AI/Fish API Key、SQLite 数据、通知原文、日志或生产备份。第三方服务可能收费，按需启用。升级前备份，不能以旧数据库覆盖新增通知。

本项目采用 [MIT License](LICENSE)。
