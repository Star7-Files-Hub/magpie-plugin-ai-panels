# 多站点 AI 面板：站点接口核对

本文对应 [magpie-plugin-ai-panels](https://github.com/Star7-Files-Hub/magpie-plugin-ai-panels) 0.6.18。安装和更新见[公开仓库安装说明](../README.md#安装和更新)。
下文保留 2026-12-12（北京时间）对原有站点公开页面、前端脚本及未登录 GET 请求的核对记录，另列新版 FreeGG、NBAPI、Elysia（2026-12-27 核对）、HollowAPI（2026-12-28 核对）与 Arcabox（2026-12-28 核对）的适配范围。核对时未使用账号凭据，也未执行登录、注册、签到、邀请奖励领取或模型调用。所有预设的自定义地址（`baseUrl`、`panelBaseUrl`、`loginUrl`）、NineK、Elysia、HollowAPI 与 Arcabox 站点地址和签到面板地址仅接受 HTTPS URL，明文 `http://`（包括回环地址）、内嵌账号密码以及不允许的查询参数或片段会被拒绝并返回中文错误。

## OmniAI

- `https://sub.omniai.cc/` 的 HTML 标题为 `Sub2API - AI API Gateway`，加载
  `/assets/index-DMg62JAm.js`，并额外挂载 `/assets/omniai-referral-bridge.js`。
- `GET /api/v1/settings/public` 的公开配置返回 `site_name: "OmniAi"`、
  `server_timezone: "Asia/Shanghai"`，自定义菜单 `daily-checkin` 指向
  `https://sub.omniai.cc/checkin/`。
- `/checkin/` 加载 `/checkin/calendar.js?v=calendar-20261203`。脚本从
  `localStorage.auth_token` 读取会话，以 `Authorization: Bearer <token>` 调用：
  `GET /api/checkin/status` 和 `POST /api/checkin`。
- 状态响应包裹在 `{code: 0, data: {...}}`；前端读取 `enabled`、`checked_in`、
  `can_checkin`、`amount`、`streak`、`next_reset_at`。领取结果读取 `data.amount`。
- 脚本将 HTTP 409 映射为当天已签。未登录 GET 状态接口实际返回 HTTP 401，正文为
  `{"code":401,"message":"请先登录"}`。
- 未登录 `GET /v1/usage` 返回 HTTP 401、`API_KEY_REQUIRED`。
- `/referrals/static/reward-dashboard.js` 属于另一个奖励组件，不参与每日签到。

## OpenMinds

- `https://openminds.one/` 的公开配置含指向 `/claim/` 的每日领取菜单；
  主脚本同样使用 Sub2API 的 `/api/v1` 面板接口与 `auth_token` / `refresh_token`。
- `https://openminds.one/claim/` 的内联脚本以网页 Bearer 令牌调用
  `GET /claim/api/status` 和 `POST /claim/api/daily`。
- 状态直接返回 JSON 对象，前端用 `enabled && !claimed_today && available >= 0.01`
  判断可否领取；领取成功读取 `amount`。`claimed_amount` 为当天已领金额。
- `/claim/api/rewards` 是邀请奖励领取，未接入自动签到。
- 未登录 `GET /v1/usage` 当前返回 HTTP 404、`unsupported_endpoint`；插件在有网页登录
  会话时回退 `/api/v1/auth/me` 读取余额。该回退的数据解析通过模拟响应验证。

## 星驰

星驰适配基于原插件 [`0.5.0` 的签到回调](https://github.com/2228293026/magpie-plugin-xingchi/blob/5a641535c4ae2f55090ccee2184570772a8e3d9d/index.mjs#L1696)。浏览器登录页为 `https://xingchiapi.com/register?aff=Q7WG5PLSS9H5`，签到接口为 `GET/POST /api/v1/user/checkin`。

原插件 `0.5.0` 在[刷新用量时调用 `tickLottery`](https://github.com/2228293026/magpie-plugin-xingchi/blob/5a641535c4ae2f55090ccee2184570772a8e3d9d/index.mjs#L1679)。`0.5.1` 在签到成功或确认当天已签后还会调用 [`drainLottery`](https://github.com/2228293026/magpie-plugin-xingchi/blob/b0176fe3914d9df8797c4bcb3739a3379fcfb14b/index.mjs#L1864) 处理积累的抽奖票和盲盒。

多站版在[签到成功或确认已签后调用 `drainLottery`](../index.mjs#L1788)，优先开盲盒，再抽转盘，最多执行 20 次。插件还会在[刷新用量时调用 `tickLottery`](../index.mjs#L2191)，按新消费或已知待办单步抽奖或开盒。可通过 `sites.xingchi.lottery: false` 关闭这两种自动操作。其他预设不触发星驰抽奖。
0.6.12 在保留上述抽奖与开盒逻辑的基础上，对照星驰上游 `0.5.4` 的客户端身份和 GPT-6.3 Astra 参数更新了请求改写：GPT/Codex 模型使用至少 `codex_cli_rs/0.178.0` 的 UA，`gpt-6.3-astra` 支持 `persistent` 思考档位与 `priority` 服务档位；响应头前的可重放连接失败在 0.6.12 曾最多自动重试一次，后续增量修复已取消星驰 Responses POST 的连接级自动重发：fetch、流式预读或 JSON 正文读取阶段连接中断时返回明确的中文错误并保留底层错误 code/cause，避免重复生成或重复计费，调用方主动中止仍按原中止错误返回。模型历史归档默认按 15 条模型输出对齐，配置项 `repackQuantum` 可设为 1–60。项目继续采用 [MIT License](../LICENSE)，保留原有版权声明。

## 轻享 AI（gogo.aiqingxiang.xyz）

- 公开首页加载 Sub2API 系列 Vue 前端。bundle 中确认 `/api/v1/auth/login`、
  `/api/v1/auth/refresh`、`/api/v1/auth/me`、`/api/v1/groups/available` 与 `/api/v1/keys`，
  会话用 `auth_token` / `refresh_token`，API 请求使用 Bearer access token。
- 主 bundle 将面板 API base 设为 `/api/v1`，因此签到模块中的 `/check-in/status` 和
  `/check-in` 最终调用 `GET /api/v1/check-in/status` 与 `POST /api/v1/check-in`。
  bundle 使用 `enabled`、`checked_in_today`、`today_reward`、`current_streak`，
  领取响应读取 `already_checked_in`、`reward_amount`。签到成功字段基于公开前端脚本，
  未登录 GET 只返回 401，实际授权响应格式未验证。
- 首页公开配置的 `api_base_url` 和 `doc_url` 都为空；插件中的
  `https://gogo.aiqingxiang.xyz/v1` 是按 Sub2API `/v1` 常见约定给出的默认值，尚未由该实例配置或授权模型请求确认。
- 证据：公开 bundle `https://gogo.aiqingxiang.xyz/assets/index-CdvsiDnn.js`、
  `https://gogo.aiqingxiang.xyz/assets/CheckInView-CmOJ9nsJ.js` 和
  `https://gogo.aiqingxiang.xyz/assets/checkIn-D_0fSCVB.js`。

## 雍和 AI（a.12300.top）

- `GET /api/v1/settings/public` 返回 `site_name: "雍和AI"`、
  `api_base_url: "https://a.12300.top/v1"`、`doc_url: ""`，因此该预设的 API base
  有公开配置作为依据。
- 公开首页的主前端与 Sub2API 会话结构相符，使用 `auth_token` / `refresh_token`、
  `/api/v1/auth/refresh`、`/api/v1/auth/me`、`/api/v1/groups/available` 和 `/api/v1/keys`。
- `https://a.12300.top/checkin/widget.js?v=20261205` 是独立签到 widget：
  `GET /api/checkin/status`、`POST /api/checkin`，使用 Bearer 网页会话，
  POST 设置 `Content-Type: application/json`，但不发送 body。前端读取
  `enabled`、`checked`、`today_amount`、`streak`；领取结果读取 `amount`、`streak`、
  `month_total`、`balance`。未登录状态 GET 返回 401，因此真实授权响应形状仍未验证。
- 根首页从当前 PowerShell 环境访问出现 TLS 错误，但签到页面与 `/api/v1/auth/me` 可只读访问，
  仅用于确认公开前端路径；没有登录或发送领取请求。

## NineK（ninek.eu.cc）

- 后续重试取得公开首页与前端资源，确认它使用独立的 NineK 面板。主 bundle
  `index-DPXeBbmB.js` 的路由定义包含 `/login` 与 `/oauth/callback/:provider`，
  登录组件为 `AuthPage-C5Q4chxl.js`。公开 `GET /api/auth/oauth/providers` 返回 GitHub 与 Linux.sb。
- 网站会话保存为 `localStorage.imageCreater_token` 和 `imageCreater_user`，面板请求使用
  `Authorization: Bearer <JWT>`。面板 API base 为 `/api`，成功响应为 `{code: 200, data: ...}`；
  `GET /api/user/me` 用于读取账号资料。
- 公开 API 文档与 Relay 页面将模型网关地址设为 `https://ninek.eu.cc/api/v1`，包含
  `/models`、`/responses`、`/chat/completions`、`/messages` 与 `/user/balance`。
  模型网关使用独立的 Relay API key，不能把网站 JWT 当成模型 key。
- `RelayCheckInPanel-pdkBcuU2.js` 通过 `GET /api/user/check-in` 读取状态，
  `POST /api/user/check-in` 领取；使用 `enabled`、`checkedIn`、`rewardAmount`、
  `minAmount` 和 `maxAmount`。只有活动开放且当天未签到时才允许领取。
- 0.6.7 新增 `ninek` 预设，以 `panelKind: "ninek"` 选择独立面板流程。浏览器登录打开
  `https://ninek.eu.cc/login`，用户完成 GitHub 登录并返回该站后读取网站 JWT；也可手动填写
  `imageCreater_token`。插件通过 `/api/relay/overview?section=keys` 选择可用模型 key，
  优先复用名为 `magpie` 的 key；只有完整列表中没有可用 key 且存在启用分组时才通过
  `POST /api/relay/tokens` 创建 `magpie`，随后从 `/api/relay/tokens/{id}/secret` 读取。
  手动填写模型 key 时不自动创建。
- 网站 JWT 与模型 key 分开保存，JWT 过期后提示重新登录；不执行 GitHub 自动登录，
  不调用 Sub2API 的分组或 refresh 接口。自动签到仍由 Magpie 原生每日调度触发。
- 证据来自公开的 `index-DPXeBbmB.js`、`AuthPage-C5Q4chxl.js`、
  `OAuthCallbackPage-CIduV2uJ.js`、`RelayPage-1TWVUqBB.js`、
  `RelayCheckInPanel-pdkBcuU2.js` 和 `ApiDocsPage-27_G5pSX.js`。
  离线模拟测试覆盖上述会话、key 选择与签到流程；本次未执行真实账号登录、创建 key、领取或模型请求。

## FreeGG（freegg.app）

- 0.6.11 新增 [FreeGG](https://freegg.app/) 预设，使用 New API 的密钥接口，默认网关为 `https://freegg.app/v1`。此预设只接受模型 API key，不注册网页登录、会话续期或签到功能。
- 本次只读核对 `GET https://freegg.app/api/status` 返回 `checkin_enabled: false`；未授权的 `/api/user/checkin` 也不能作为可用入口。站点所说的“登录即送”对应 New API 的 Daily Allowance 设置：已登录用户每天首次打开面板时由站点自动发放固定额度，和手动签到接口是两套机制。FreeGG 当前浏览器会话的 access token 只在内存中，刷新依赖 HttpOnly 的 `new_api_refresh` cookie 与 `X-Auth-Session`，现有插件的 localStorage 令牌读取流程不能安全复用。因此 0.6.12 仍保持 API key-only，不注册伪签到钩子；是否开启 Daily Allowance 也不会由公开状态接口披露。
- 插件通过 `GET /v1/models` 获取当前密钥的模型清单。模型声明 `supported_endpoint_types` 时，按支持的协议选择 Responses、Messages 或 Chat Completions。仅支持生图或向量接口的模型会跳过。
- 插件向 Magpie 报告的上下文窗口最多为 **180,000 token**，仅适用于 FreeGG。在已有配置、已知模型规格和上游明确返回的有效窗口中取较小值。没有明确窗口信息的未知模型沿用 128,000 token 的默认值。模型清单刷新失败时，已有模型配置仍受上限约束。
- 在 Magpie 中为某个模型或客户端（agent）单独设置的窗口可以覆盖插件值。此限制作用于模型窗口配置，插件不会主动截断请求正文。
- `GET /api/usage/token/` 使用网关同源地址。插件按每 500,000 额度单位折合 1 USD 显示密钥用量。若接口返回 `user_quota.total_available`，优先显示账户余额。用量查询失败时直接返回错误，不尝试网页接口。
- [离线测试](../test/freegg.test.mjs)使用模拟响应，覆盖凭据和请求头的站点隔离、模型与协议选择、窗口上限以及用量换算。尚未用真实密钥验证该站的模型调用和余额。

## Arcabox（arcabox.org）

2026-12-28（北京时间）只读核对 `https://arcabox.org/` 的公开页面、前端脚本和无需登录的 GET 请求，未使用账号凭据、Cookie、API key，未执行登录、注册、领取 POST 或模型调用。`GET /api/v1/settings/public` 显示该站为 Sub2API 面板（`version: "0.2.30"`）：`site_name: "方舟Ai"`、`site_subtitle: "梦想出发的地方"`、`server_timezone: "Asia/Shanghai"`、`api_base_url: "https://arcabox.org"`；`registration_enabled: true`、`email_verify_enabled: true`、`affiliate_enabled: true`、`subscription_enabled: true`、`purchase_subscription_enabled: true`、`payment_enabled: false`；仅 `github_oauth_enabled: true`（其他 OAuth 开关均为 false），`turnstile_enabled`、`tencent_captcha_enabled`、`aliyun_captcha_enabled` 均为 false。面板 API 前缀为 `/api/v1`，模型网关按 Sub2API 约定使用 `https://arcabox.org/v1`（未登录 `/v1/models` 等返回 401 `API_KEY_REQUIRED`，而非 404）。

### 实测确认

- 公开 Logo `GET /logo.svg` 为 1403 字节 SVG（`<title>皮卡丘图标</title>`，`viewBox="0 0 240 240"`），已随包保存为 `icons/arcabox.svg`。
- `GET /health` 返回 HTTP 200 `{"status":"ok"}`。
- 未登录 `GET /v1/models`、`/v1/usage`、`/v1/responses` 均返回 HTTP 401、`API_KEY_REQUIRED`。
- 未登录面板 GET `/api/v1/user/checkin`、`/api/v1/auth/me`、`/api/v1/user/profile`、`/api/v1/user/points`、`/api/v1/usage`、`/api/v1/keys`、`/api/v1/groups/available`、`/api/v1/user/feature-toggles` 均返回 HTTP 401、`UNAUTHORIZED`，说明这些路径存在且鉴权在服务端。
- 不存在的 `/api/v1/nonexistent` 返回 HTTP 404；未登录 `GET /api/v1/user/points/checkin` 返回 HTTP 404（未发送 POST，不能据此判断该积分接口是否可用）。

以上只读请求未获得任何授权后的响应正文；真实账号的签到状态、领取结果和面板资料样例均未在线验证。

### 从前端源码推断

- 公开前端 chunk（`index-VClauQDI.js`、`checkin-RaNcGU4W.js`、`CheckinView-Op_dLKdl.js`、`user-sGK0BdKc.js`、`usage-DxRFo6V8.js`、`points-Dh2LpeZN.js`）显示：会话保存在 `localStorage.auth_token` / `refresh_token`，面板请求使用 `Authorization: Bearer <access_token>` 与 `X-User-UI-Request: 1`；账号、密钥、分组和续期沿用 Sub2API 的 `/auth/me`、`/keys`、`/groups/available`、`/auth/refresh` 流程。
- 签到状态接口为 `GET /api/v1/user/checkin`，领取为 `POST /api/v1/user/checkin`，正常提交 `{}`；前端读取 `enabled`、`eligible`、`checked_in`、`date`（`YYYY-MM-DD`）、`registered_date`、`entries: [{date, amount}]`、`monthly_count`、`cards`、`card_ledger`、`invited`、`legacy_access`、`recharge_required`、`qualifying_recharge`、`invitation_enabled`。前端以服务端返回的 `eligible` 为准，邀请/充值字段用于解释不可领取原因。
- 前端签到路由另有 `/user/feature-toggles` 的 `balance_checkin_enabled` 开关保护；积分签到 `/user/points/checkin` 是独立接口，不纳入插件签到。
- 上述字段和响应形状来自公开压缩前端脚本，未用真实账号验证；插件离线测试只使用模拟响应。

### 插件实现与边界

- 0.6.18 新增 `arcabox` 预设，供应商 ID `arcabox`，名称/显示名“方舟Ai”，网关 `https://arcabox.org/v1`，面板 `https://arcabox.org`，签到适配器 `checkin: "arcabox"`，`lottery: false`、`gatewayCompatibility: false`。
- 账号登录链接固定为 `https://arcabox.org/register?aff=9JFMYW6PEDWA`；允许通过 `sites.arcabox.loginUrl` 覆盖为其他 HTTPS 地址（允许查询参数，不允许片段）。浏览器登录使用默认 Sub2API CDP 流程打开该链接，等待返回站点后的 `auth_token`，并自动复用或创建可用的分组模型 key。另提供「方舟Ai API key」和「方舟Ai 网页令牌（可自动签到）」两种方式，网页令牌接受 `access_token`、可选 `refresh_token`、已有 API key、请求头与模型/API 路径规则。
- 只有签到接口 `GET/POST /api/v1/user/checkin` 经由 `arcaboxRequest` 发送：严格校验 HTTPS、站点同源和接口路径，遇 401 或会话过期标记时最多续期并重试一次。账号、密钥、分组、用量回退和续期等其他面板请求沿用通用 Sub2API 流程（`panelRequest`，携带 Bearer 与 `X-User-UI-Request: 1`）。续期使用 `/api/v1/auth/refresh` 并保存新的 `panelToken` / `refreshToken`，`refreshLead` 为 5 分钟。网页令牌登录会通过 `GET /api/v1/auth/me` 校验会话；浏览器登录直接读取返回站点后的页面会话，再同步可用分组与密钥。面板会话续期失败提示重新通过浏览器或网页令牌登录。
- 签到先 `GET /api/v1/user/checkin` 读取状态，严格校验布尔/日期/金额字段。仅在 `enabled: true`、`eligible: true` 且 `checked_in: false` 时提交一次 `POST {}`，不调用积分签到。领取后只有响应确认 `checked_in: true` 才报告完成，到账额度仅采纳当日 `entries` 的新增正差额；缺少明确差额时不猜测额度。领取结果格式异常、业务失败或连接中断时只再读一次状态确认，不重复 POST；GET 连接级错误最多补试一次，超时或主动中止不重试。状态窗口以北京时间次日 00:00 作为卡片估算并标记为参考（`aside: true`），不向 Magpie 传递 `until`。
- 用量优先 `GET /v1/usage`；失败且有面板会话时回退 `GET /api/v1/auth/me`，读取 `balance`、`dedicated_balance`（显示“专属额度”）并附带签到状态。模型列表使用 `GET /v1/models`；只使用 API key 时没有面板会话，不显示签到和面板余额。
- 离线测试 `test/arcabox.test.mjs` 覆盖预设和精确注册链接、三种登录、面板请求与严格校验、签到状态解析、领取/已签/未开放/不满足条件、401 续期一次、领取结果不明确时的只读复查、连接中断与超时、AbortSignal、浏览器回调、网页令牌与密钥选取、用量回退及模型列表。未使用真实账号登录、签到或模型调用，真实授权响应仍待用户在站点验证。

## 结论和边界

OpenMinds、OmniAI、轻享 AI、雍和 AI 与 Arcabox 的公开前端属于 Sub2API 面板体系，但每日领取使用
各站不同的独立路由与字段；预设同时绑定地址和签到适配器。NineK 使用独立面板，
网站 JWT、模型 API key 和签到路由均单独适配。FreeGG 仅使用 New API 的密钥接口；Elysia 使用
New API 面板，但以访问令牌加 `New-Api-User` 鉴权，签到与用量字段单独适配。HollowAPI 使用 New API
风格面板，但访问令牌通过 Cookie 会话刷新，面板请求以访问令牌加 `X-Device-Id` 鉴权，每日奖励使用独立的
`/api/user/daily-rewards` 接口。替换域名只有在目标站同时采用相同的登录、模型、签到路径与字段时才可沿用适配器。

## 浏览器登录存储与供应商图标

轻享 AI 浏览器登录时可能出现以下存储访问错误：
`SecurityError: Failed to read the 'localStorage' property from 'Window': Access is denied for this document.`
直连和代理访问都可能出现该错误。原实现用 CDP 在页面 JavaScript 上下文直接读取
`localStorage`；页面存储访问被浏览器拒绝时，这个脚本异常被插件当作致命登录错误。

现实现通过 `Page.getFrameTree` 核实目标标签页的顶层文档与预期面板来源，再用
`DOMStorage.getDOMStorageItems` 读取同一来源的存储项。CDP 的 DOM Storage 接口不可用时，才回退到
`Runtime.evaluate`；回退表达式先核对 `location.origin`。子 frame、跳转到别站的标签、Chrome
错误页及无法确认来源的页面不会用于取得会话。令牌缺失时不会报登录成功。持续存储拒绝时等到本次
登录时限结束后提示完成页面验证、重载或改用网页令牌登录。离线 mock 测试覆盖 DOM Storage 读取、
受保护页面的回退、跨源拒绝、拒绝时诊断、恢复与取消；本次未用真实账号验证 Chrome 对该站的实际
CDP 行为。

十一个 `auth.icon` 以资源文件随包携带，运行时不请求第三方图床。星驰使用
`https://xingchiapi.com/logo.svg`；OmniAI 使用用户提供的蓝紫渐变无限符号 PNG，替换此前与星驰
内容相同的 `https://sub.omniai.cc/logo.svg`。OpenMinds 的 PNG、轻享的 SVG、雍和的
PNG 从相应首页公开配置中的内嵌 Logo 提取；
NineK 使用其公开登录页面引用的 `https://ninek.eu.cc/ninek-logo.png`。FreeGG 和 NBAPI 使用各自站点的 PNG 图标；Elysia 使用公开的 `https://elysia.h-e.top/logo.png`；HollowAPI 使用公开的 `https://hollowapi.cv/logo.png`（128×128 PNG），已随包保存为 `icons/hollowapi.png.base64`；Arcabox 使用公开的 `https://arcabox.org/logo.svg`。
各站图标分别绑定到供应商自身的 `auth.icon`，仅用于识别相应站点，权利归各自权利人所有。

现有离线测试涵盖十一站网关路由、十站签到、账号隔离、Sub2API 令牌续期、NineK、Elysia 与 HollowAPI 的网站会话和模型 key 分离、Arcabox 独立签到与用量回退、金额与连续天数、重复签到、错误响应、
API key 请求头、模型来源、分组和缓存隔离，以及 HTTPS 地址校验、星驰 Responses 连接中断不重发、Elysia 分页边界/复查/中止、HollowAPI 会话刷新/设备 ID/精确登录链接和 CDP 超时。真实账号的完整登录、领取和模型调用仍需
用户在相应供应商登录后验证，公开接口核对不能证明账号相关操作一定成功。

## Magpie 原生签到

除 FreeGG 外，其余十个预设都通过 `auth.checkin` 向 Magpie 声明签到能力。Magpie 负责显示开关、安排时间、选择账号、去重和保存结果。插件收到 Magpie 的调用后，按该站的协议检查状态、在可领取时提交请求，并返回结果。插件没有独立的定时器。仅用模型 API key 登录的账号缺少网页会话，无法签到。

| Magpie 原生入口 | 作用 |
| --- | --- |
| 「用量」页该站首个账号的「自动签到」，或「供应商 → 编辑 → 高级 → 路由 → 签到」中的「每日自动签到」 | 共用 `settings/plugin-checkin`，控制同一个 `pluginCheckins[供应商 ID]`。十站默认关闭，各站独立。 |
| 「高级 → 路由 → 签到」中的账号开关 | Magpie 只列出勾选「使用」的账号。原版 `v0.1.6343` 在同站有至少两个这样的账号时显示「关闭 / 开启」。通过 `settings/checkin-account` 保存到 `checkinOff`，按供应商和登录账号标识区分。关闭总开关仍保留账号选择。[兼容补丁](https://github.com/Star7-Files-Hub/magpie-plugin-ai-panels/blob/main/compat/README.md) 补齐单账号开关，并修复同名卡片的设置定位。 |
| 「用量」页该站的「立即签到」 | 通过 `usage/plugin-checkin` 处理该站待签账号，跳过排除的账号。 |
| 供应商编辑页账号行或「高级 → 路由 → 签到」中的单账号签到 | 通过 `usage/checkin-account` 指定一个账号。即使该账号被排除在自动签到之外，也可在编辑页中单独手动签到。操作不改变每日开关。 |

开启「每日自动签到」后，可以在「此服务商的签到时间」选择「单独时间」或「跟随所有服务商」。Magpie 通过 `settings/checkin-at` 保存时间和设置时的时区。以 NineK 为例，`checkinAtOf["plugin:ninek"]` 优先于全局 `checkinAt`，独立时区保存在 `clockZones["checkinAtOf/plugin:ninek"]`。未保存时区时，采用运行 Magpie 的设备时区。没有固定时间时，从北京时间 00:00 起尝试。手动签到无需等到设定时间。

### 执行和复查

以下行为按所核对的 Magpie 源码说明，未在运行中的网关实测。

- `workbuddy_checkin.go` 中的 `keepCheckedIn` 在启动约两分钟后首次检查，此后每分钟判断是否到期。到点时电脑休眠或 Magpie 未运行，恢复后可补签当天，不补往日。
- `plugin_checkin.go` 和 `checkin.go` 按供应商和登录账号在 `plugin-checkin.json` 保存结果。已有有效的当天领取记录时，Magpie 跳过该账号。普通失败通常等约 30 分钟重试，离线错误从约 1 分钟起逐步延长间隔。
- 北京时间中午前，如果 Magpie 当天尚未记录领取，站点却返回已签、活动未开放或暂不可领，Magpie 可能每隔约 30 分钟复查。若站点明确给出带时区的未来重置时间，适配器可通过 `until` 传给 Magpie。没有明确时间时，插件不会用猜测的午夜时间推迟复查。

账号卡片上的「每日自动签到调度」读取 Magpie 设置和当前账号标识，显示未启用原因或生效的时间与时区。无法确认设置或账号时会提示「状态未知」。该窗口只说明调度状态，实际领取结果以站点状态和 Magpie 的签到记录为准。

### 旧版关闭设置

旧版插件明确保存了 `pluginOptions[供应商 ID]["auto-checkin"] === false` 或账号 `metadata.autoCheckin === false` 时，升级后保留该限制。Magpie 调用 `auth.checkin` 时不区分自动和手动，恢复前两种签到都会受到限制。

要解除旧限制，在对应供应商编辑页或账号用量卡片上操作一次「恢复跟随 Magpie 每日签到」。若站点和账号都曾关闭，请分别恢复。恢复不触发领取，也不改变 Magpie 原生开关和时间。其他站点和账号直接使用原生设置。

### 原生签到的离线验证记录

0.6.10 的 22 个文件中，463 项测试全部通过，覆盖星驰签到后清票/开盲盒（上限 20 次、失败签到不触发、续期令牌复用、非星驰站点隔离）与用量驱动抽奖。0.6.12 的 25 个测试文件共 489 项离线测试全部通过；该版本继续使用 Magpie 原生调度，并把历史归档边界默认设为 15 条模型输出，可通过插件选项 `repackQuantum` 调整为 1–60 的整数。归档会保留完整原文、附件和当前请求，只有达到已知模型上限时才重打包。0.6.17 新增 Elysia 签到，27 个测试文件共 556 项离线测试全部通过；并补充 HTTPS 地址校验、星驰 Responses 连接中断不重发、Elysia 密钥对象响应兼容、分页边界与复查提示等离线回归。0.6.18 新增 HollowAPI 与 Arcabox（方舟Ai）签到，29 个测试文件共 599 项离线测试全部通过；新增 `test/hollowapi.test.mjs` 与 `test/arcabox.test.mjs`，覆盖预设注册与精确登录/注册链接、浏览器刷新表达式与会话等待、设备 ID、密钥选取、签到领取/复查/中断、Telegram 与 Turnstile 提示、用量换算与回退、网关规则隔离、站点绑定变化、AbortSignal 和中止；以上验证不涉及实际网关、真实账号或定时器到点执行。

## 按 API 密钥、模型或 API 路径设置请求头

十一个预设共用插件级 `apiKeyHeaders` 和 `modelApiHeaders`。API 密钥按实际使用的 key 精确匹配，包含切换分组后选中的 key。站点级 key 规则按头名称与全局规则合并，同名头由站点规则覆盖。API 路径规则按精确路径匹配，可选 HTTP 方法。完整 URL 规则会额外限定 origin。模型规则按请求体中的模型 ID 精确匹配，并优先于 API 路径规则。主模型请求、模型列表、网关用量以及工具能力探测都经过同一规则解析。同类模型/API 规则中，账号保存的请求头覆盖插件全局规则中的同名头。`sites.<预设>.modelApiHeaders` 则为该预设替代全局模型/API 规则。规则头只加到已配置的模型网关 origin，面板登录和签到请求不使用它们。请求头使用 `Headers.set` 合并，因此同名的 `user-agent`、`originator` 等字段会覆盖调用方原值；星驰 GPT/Codex 的手动 `user-agent` 需要至少为 `codex_cli_rs/0.178.0`，旧版本如 `0.167.0` 会被网关拒绝。

0.6.11 的内嵌面板和本地编辑器均可下拉选择「模型 ID」和「API 路径」。选择「自定义…」可补充列表外的匹配值；0.6.12 同步加入 `gpt-6.3-astra` 的 `persistent` 思考档位和 `priority` 服务档位。

- 模型候选来自已配置的规则和内置模型。内嵌面板还会通过 Magpie 的 `usage:day` 读取本站近 30 天使用过的模型并优先展示。用量读取不可用时保留其他候选。下拉列表不代表密钥的实时模型权限。
路径候选包括启用站点的通用路径、限定单站的完整 URL 和已配置路径。NineK 的模型前缀为 `/api/v1`，FreeGG、Elysia 和 HollowAPI 的用量路径为 `/api/usage/token/`，Arcabox 与其他 Sub2API 预设使用 `/v1/usage`。

供应商编辑页内嵌的「请求头」面板支持按 API 密钥、模型 ID 或 API 路径匹配。单条规则直接点「保存」；多条规则可先「暂存并继续添加」，最后统一保存。此面板与下述本地编辑器都修改插件请求头配置，不要求重新登录已有账号。

请求头编辑器参照 [Magpie](https://github.com/yetone/magpie) 原生样式及七组请求头预设（MIT，见 LICENSE）。面板没有额外外框，名称和值使用细边框输入框。「{ }」展开编辑 JSON 对象和数组，折叠或保存时压缩为单行。预设仅补充缺少的字段或空值，保留手工填写的值。

旧版 0.6.8 通过 453 项离线测试（22 个文件）。该版请求头面板在隔离浏览器中使用模拟的 Magpie 接口验证了 680px 浅色、720px 深色和 320px 窄屏布局，以及预设菜单、JSON 编辑、密钥遮盖、切换类型清空目标、暂存、编辑、取消、删除、合并保存、无效请求头和并发冲突提示。

Magpie 账号设置界面不提供已有账号 metadata 的任意 JSON 编辑入口。新增的 `scripts/request-headers-editor.mjs` 提供“API 密钥 / 模型 ID / API 路径”三种匹配方式，支持新增、编辑和删除规则。它编辑插件全局 `options.apiKeyHeaders` 与 `options.modelApiHeaders`，保留其他插件选项与其他插件登记项，写入前备份 `plugins.json`，并在请求头配置发生并发修改时拒绝覆盖。只提交其中一项规则时，会保留另一项配置；修改已有 key 的请求头不需要重新登录。列表遮盖显示 API 密钥，编辑时使用密码输入框。网页仅监听 `127.0.0.1`，使用随机会话令牌并在空闲超时后关闭。该编辑器不重写账号凭据，也不会主动重启 Magpie。

保存后的规则在宿主重新读取插件配置时生效。上游 `internal/plugin/store.go` 的 `hostPart` 将普通 provider 插件 options 纳入共享插件宿主状态，`checkList` 在配置变化后将宿主标记为过期；这可能触发自动重载，因此建议在没有进行模型请求时保存。尚未通过真实网关验证本机二进制的自动重载时机；若未自动更新，可在空闲时重新打开 Magpie。`magpie plugin list --json` 的 `loaded` 只说明配置对应的插件加载记录，不能证明当前运行的网关进程已经采用新代码或规则。

请求头规则解析的 Bun 离线测试覆盖实际 key、路径、方法、绝对 URL 主机隔离、精确模型 ID、非法头拒绝和优先级。编辑器的 Node 离线测试使用临时 `plugins.json`，覆盖 key 规则新增、修改、重命名和删除，以及模型/API 保存、备份、保留其他配置、并发冲突、非法请求头和 loopback 绑定；没有请求供应商网关。

## NBAPI（`nbapi`）

2026-12-18（北京时间）对 `https://nbapi.moyuhut.top/` 做了只读公开 GET 探测，未使用账号、API key 或 POST 请求。首页返回 NBAPI 单页应用；`/v1/models`、`/models` 和 `/v1/usage` 未带凭据时均返回 `401 API_KEY_REQUIRED`，响应明确支持 `Authorization: Bearer`、`x-api-key` 和 `x-goog-api-key`。`/api/status`、`/api/user/checkin`、`/api/v1/models` 和 `/api/usage/token/` 未发现可用接口。

因此新增 `nbapi` 预设，网关地址为 `https://nbapi.moyuhut.top/v1`。预设支持浏览器面板登录、网页令牌登录和 API key 登录；面板会话用于账号、分组、专属额度、会话续期和签到。模型列表走 `GET /v1/models`，用量走通用 `GET /v1/usage`，必要时回退到面板 `/api/v1/auth/me`。站点首页公开 favicon 已随插件打包到 `icons/nbapi.png.base64`。

2026-12-18（北京时间）再次只读获取首页静态资源，发现 `/checkin` 每日签到页面和 `DailyCheckinView-z1S6-U8d.js` 已公开。主前端将该路由标为 `requiresAuth: true`。`user-BWnry0vc.js` 调用 `GET /user/daily-checkin` 和 `POST /user/daily-checkin/claim`，API 基址为 `/api/v1`；请求拦截器从 `localStorage.auth_token` 设置 Bearer 令牌，并对 `/user/` 路径设置 `X-User-UI-Request: 1`。状态页面读取 `checked_in`、`min_reward`、`max_reward`、`next_reset_at`、`balance`；领取页面读取 `claimed`、`reward`。

公开规则文案为：每个用户每天签到一次；奖励为随机 5–20 整数额度并实时计入余额；每日 00:00（北京时间）重置。状态接口的未授权只读 GET 返回 401，因此真实账号的 JSON 样例和领取响应未在线验证。本插件对签到状态请求使用 `timezone=Asia/Shanghai` 查询参数和 `X-User-UI-Request: 1`，依公开前端结构先检查 `checked_in`，仅在其为 `false` 时发送领取请求；领取结果要求 `claimed: true` 且 `reward` 为 5–20 的整数，否则不报告到账，结果不明确时只复查状态，不重发领取。领取连接或响应体读取中断后也按不确定结果处理：只发送状态 GET 复查，确认 `checked_in: true` 才返回已完成，不猜测奖励额度；状态 GET 遇连接级错误最多补试一次。未使用账号、Cookie 或 API key；没有发送领取 POST。

## Elysia（elysia.h-e.top）

2026-12-27（北京时间）只读核对 `https://elysia.h-e.top/` 的公开页面、前端脚本和无需登录的接口，未使用账号、Cookie、API key 或负责人凭据，未执行登录、注册、签到 POST、Turnstile 或模型调用。

- `GET https://elysia.h-e.top/api/status` 返回 New API 部署信息（版本号 `6500`），站点名为“烁”，货币显示为“火花”（`quota_display_type: "CUSTOM"`、`quota_per_unit: 500000`），`checkin_enabled: true`、`linuxdo_oauth: true`、`linuxdo_minimum_trust_level: 1`、`turnstile_check: false`。`/logo.png` 为 180×180 PNG，已随包保存为 `icons/elysia.png.base64`。
- 公开前端为 React 单页应用，主脚本 `index.bbb58a0804.js` 及异步 chunk（含签到 `68.9f87b3464b.js`、API 密钥 `1799.1ada827dd8.js`）显示：请求使用同源 Cookie 会话，并从 `localStorage` 的 `uid` 设置 `New-Api-User` 请求头；本地存储只保存 `uid` 与 `aff`，不保存访问令牌。插件不复用浏览器 Cookie 会话，而是在页面上下文调用一次 `GET /api/user/token` 换取访问令牌后，以 `Authorization: Bearer <访问令牌>` 加 `New-Api-User: <uid>` 调用面板接口。LinuxDo OAuth 入口为 `GET /api/oauth/state?provider=linuxdo` 并跳转 `connect.linux.do`，回调为 `GET /api/oauth/linuxdo`。
- 签到 chunk 调用 `GET /api/user/checkin?month=YYYY-MM` 读取状态、`POST /api/user/checkin` 领取；页面读取 `success`、`data.stats.checked_in_today`、`data.stats.records[]` 与领取的 `data.quota_awarded`，并用 `quota_awarded / quotaPerUnit` 显示火花。访问令牌弹窗调用 `GET /api/user/token`。
- API 密钥 chunk 使用 `GET /api/token/?p=&size=`、`POST /api/token/`、`PUT /api/token/`、`DELETE /api/token/:id/` 与 `POST /api/token/:id/key`；页面显示或复制密钥时补上 `sk-` 前缀，创建表单默认 `unlimited_quota: true`、`expired_time: -1`。
- 对照公开的 New API 0.13.2 后端源码核对：`/api/user/token` 每次调用都会重新生成并覆盖用户访问令牌；`/api/user/self`、`/api/user/checkin` 与 `/api/token/*` 同时校验 `Authorization: Bearer <access_token>`（也兼容无 Bearer 前缀）和 `New-Api-User: <uid>`；`/api/usage/token/` 使用 API key 鉴权，返回 `code: true` 与 `data.total_used`、`data.total_available`、`data.unlimited_quota` 等。`/api/user/checkin` 状态返回 `{success: true, data: {enabled, min_quota, max_quota, stats: {total_quota, total_checkins, checkin_count, checked_in_today, records}}}`；领取成功返回 `{success: true, message: "Check-in successful", data: {quota_awarded, checkin_date}}`；重复领取提示 `Already checked in today`，未开启提示 `Check-in feature is not enabled`，令牌无效返回 HTTP 200 的 `{success: false, message: "Unauthorized, invalid access token"}`，缺少或错配 `New-Api-User` 返回 HTTP 401。
- 未登录只读探测：`GET /api/user/checkin` 返回 HTTP 401 `{"message":"Unauthorized, not logged in and no access token provided","success":false}`；带无效 `Authorization: Bearer ...` 返回 HTTP 200 `{"message":"Unauthorized, invalid access token","success":false}`。真实账号的状态样例、领取响应、Turnstile 触发条件和模型调用未在线验证。
- 0.6.17 新增 `elysia` 预设，网关为 `https://elysia.h-e.top/v1`，`panelKind: "elysia"`、`checkin: "elysia"`，账号登录链接为 `https://elysia.h-e.top/sign-up?aff=qNIM`。浏览器登录打开该页面并明确提示使用 LinuxDo 账号登录，读取返回站点后的 `uid`，在页面上下文调用一次 `/api/user/token`，再用访问令牌与 `uid` 读取资料、复用或创建 `magpie` 密钥（列表完整且无可用密钥时创建，读取 `POST /api/token/:id/key` 返回的 `data.key`（兼容纯字符串）后补 `sk-`）。密钥列表按分页返回的唯一有效 ID 计数判断完整性，异常 `page_size`、后续页 `total` 变化、重复页或格式异常不会被误判为“未创建新密钥”；创建后复查异常会单独提示密钥已创建但重新读取失败。网页令牌登录要求访问令牌与 `uid`；单独 API key 仅用于模型网关。
- 插件请求同时发送 `Authorization: Bearer <访问令牌>` 与 `New-Api-User: <uid>`；模型/网关请求头规则不会加到面板登录和签到请求。签到先 GET 状态，仅在 `enabled: true` 且 `checked_in_today: false` 时 POST 一次；领取结果缺少 `quota_awarded` 时只读复查 GET，领取请求返回普通业务失败或连接中断时只读复查一次 GET，不重发 POST；过期、已签、未开放、Turnstile 直接结束，也不猜测奖励。领取连接中断仅对连接级异常使用“领取连接中断”提示，非连接异常（如超时）单独提示请求异常，两者均保留“领取结果尚未确认，未重复发送领取请求”；CDP 超时只匹配完整错误消息 `CDP timed out`，避免包含该文本的其他错误被误判。当前只读核对 `/api/status` 为 `turnstile_check: false`；若站点日后开启 Turnstile 人机验证并返回相关错误，插件不会绕过，直接失败并提示到网站手动签到；禁用返回未开放；HTTP 401 或令牌无效提示重新使用 LinuxDo 账号登录。状态 GET 遇连接级错误最多补试一次。
- 用量：有面板会话时并行读取 `/api/user/self` 与签到状态，余额按 500,000 原始额度 = 1 火花显示；仅 API key 时读取 `GET /api/usage/token/`，不限额密钥只显示已用额度，不伪造余额。
- 离线测试 `test/elysia.test.mjs` 使用模拟响应和模拟 CDP，覆盖预设、LinuxDo 登录提示与链接、uid/令牌/密钥流程、并发串行、签到领取与不确定结果复查、Turnstile、用量换算、网关规则隔离、站点绑定变化、分页边界与复查提示、AbortSignal 中止和 CDP 超时；未使用真实账号登录、领取或模型调用。

## HollowAPI（hollowapi.cv）

2026-12-28（北京时间）只读核对 `https://hollowapi.cv/` 与 `https://hollowapi.cv/rewards` 的公开页面、前端脚本和无需登录的接口，未使用账号、Cookie、API key 或负责人凭据，未执行注册、登录、签到 POST、Turnstile 或模型调用。负责人提供的账号登录链接为 `https://hollowapi.cv/sign-up?aff=132m`，已原样用于预设 `loginUrl` 与浏览器登录页；未实际走注册流程验证该链接的落地页面或邀请参数效果。

### 已实测确认（未登录只读）

- `/` 与 `/rewards` 返回同一 SPA HTML（标题 `Hollow API`），主脚本为 `/static/js/index.64d5f1024a.js`；响应头包含 `X-Oneapi-Request-Id`。
- `GET https://hollowapi.cv/api/status` 返回 `system_name: "Hollow API"`、`server_address: "https://hollowapi.cv"`、`checkin_enabled: false`、`turnstile_check: false`、`turnstile_site_key: ""`、`quota_display_type: "USD"`、`quota_per_unit: 500000`、`usd_exchange_rate: 7.3`；注册开启、邮箱验证关闭、OAuth/passkey 关闭、`password_login_encryption_enabled: false`。
- 未授权 API 返回 HTTP 401 JSON `{"code":"AUTH_UNAUTHORIZED","message":"Unauthorized, invalid access token","success":false}`。`/logo.png` 为 128×128 PNG（9,945 字节），已保存为 `icons/hollowapi.png.base64`。

### 从前端源码推断（未使用真实账号验证授权响应）

- 签到页面 chunk `qzi.js` 调用 `GET /api/user/daily-rewards`（要求 `success && data`）与 `POST /api/user/daily-rewards/claim`（无请求体）。成功提示读取 `e.data.message || "Daily reward claimed!"` 后刷新；错误提示读取 `e.data?.message || "Unable to claim reward"` 或 `response.data.message || "Failed to load daily rewards"`。状态字段包括 `current_streak`、`claimed_today`、`next_claim_sec`、`next_day`（缺省按 1 处理）、`ladder`（`[{day,label}]`）、`telegram_linked`、`in_tg_channel`、`channel_url`（`https://t.me/Hollowapi`）、`bot_url`（`https://t.me/Hollowapibot`）和 `astra`（`limit_usd`、`used_usd`）。已领取时页面显示 `Next reward in ...`；按钮为 `Claim Day ${next_day ?? 1}`，在请求中、加载中、无数据或 `claimed_today` 时禁用。`!telegram_linked || !in_tg_channel` 时页面显示“Join @Hollowapi & Link Telegram to Unlock Rewards”，提示通过 @hollowapibot 绑定后加入 @Hollowapi；前端不阻止点击领取，服务端可能拒绝。
- 认证：访问令牌只保存在页面内存的 zustand store，不写入 `localStorage`。页面 Cookie `new_api_has_session` 存在时，启动阶段调用 `POST /api/user/auth/refresh`（axios `withCredentials: true`、无请求体、可选 `X-Auth-Session: sid`，请求头含 `Cache-Control: no-cache, no-store`）；响应为 `{success: true, data: {access_token, token_type: "Bearer", access_expires_at, user, session}}`，其中 `access_expires_at` 为 Unix 秒，`user` 含正整数 `id`、`username`、`role` 与可选 `email`，`session` 含 `sid`、`current`、`login_method`、IP、UA 与时间字段。401 时重试一次刷新；刷新错误码包括 `AUTH_REFRESH_RACE` 与 `AUTH_SESSION_MISMATCH`。登录与注册分别调用 `POST /api/user/login?turnstile=...`、`POST /api/user/register?turnstile=...`，登出为 `POST /api/user/auth/logout`；插件不会提交这些表单。
- 请求头：axios 拦截器从 `localStorage.hollow_device_id`、Cookie `hollow_did` 或新生成的 `dev_` 加 24 位十六进制取得设备 ID 并持久化，取值需匹配 `/^[A-Za-z0-9_-]{8,128}$/`；面板请求发送 `Authorization: Bearer <access_token>` 与 `X-Device-Id`，不发送 `New-Api-User`。
- 其他前端接口包括 `/api/user/self`、`/api/user/self/groups`、`/api/user/models`、`/api/status`、`/api/notice`、`/api/pricing`。API 密钥 chunk `kc.js` 使用 `GET /api/token/?p=&size=`（返回 `items`、`total` 及可选 `page_size`）、`POST /api/token/`、`POST /api/token/:id/key`（返回字符串或 `{key}`），以及修改、删除与搜索接口；结构与本插件已适配的 Elysia New API 面板一致。公开状态中的 `checkin_enabled: false` 对应旧 `/api/user/checkin` 接口，不是每日奖励接口。

### 插件适配（0.6.18）

- 新增 `hollowapi` 预设：网关 `https://hollowapi.cv/v1`，面板 `https://hollowapi.cv`，`panelKind: "hollowapi"`、`checkin: "hollowapi"`，`loginUrl` 严格为 `https://hollowapi.cv/sign-up?aff=132m`（单元测试精确断言），每日签到页面为 `https://hollowapi.cv/rewards`。
- 浏览器登录：打开上述登录链接，提示在页面中登录或注册 HollowAPI 账号（可使用邮箱注册）；只在返回站点 origin 且存在 `new_api_has_session` Cookie 时，在页面上下文调用 `POST /api/user/auth/refresh`（`credentials: "include"`，无请求体，可选 `X-Device-Id`），严格校验响应字段并轮询等待登录完成。401、409、5xx、`AUTH_REFRESH_RACE`、`AUTH_SESSION_MISMATCH` 与网络错误按可重试处理；持续的非临时错误在 4 秒宽限后报错。插件不保存浏览器 Cookie。
- 取得访问令牌后读取 `GET /api/user/self`，分页读取 `GET /api/token/?p=&size=100`，优先复用可用的 `magpie` 密钥，其次复用其他可用密钥；仅在列表完整且没有可用密钥时创建 `magpie`（`unlimited_quota: true`、`expired_time: -1`），再按分页完整性复查并调用 `POST /api/token/:id/key` 读取密钥（兼容字符串与 `{key}`），缺少 `sk-` 前缀时补齐。分页异常、重复页、格式异常或创建后复查异常均单独提示，不会误判为“未创建新密钥”。网页令牌登录只要求 `access_token`，可选填现有 API key，不要求 `uid` 或 `refresh_token`；未手动指定 key 时走同一密钥选取流程。设备 ID 优先复用浏览器会话中的值，否则生成并保存 `dev_` 加 24 位十六进制。
- 面板请求发送 `Authorization: Bearer <access_token>` 与 `X-Device-Id`，不发送 `New-Api-User`；模型/网关请求头规则只加到模型网关和 API key 用量请求，不用于面板登录、签到和余额读取。访问令牌失效时提示重新通过浏览器登录或在网站重新获取访问令牌。
- 每日签到：先 `GET /api/user/daily-rewards`，仅在 `enabled !== false` 且 `claimed_today: false` 时 `POST /api/user/daily-rewards/claim` 一次（无请求体）。状态解析 `claimed_today`、`current_streak`、`next_claim_sec`、`next_day`、`ladder`、`telegram_linked`、`in_tg_channel` 与可选 `astra`；`enabled: false` 返回未开放，`claimed_today: true` 返回已签到。领取结果不明确、普通业务失败或连接中断时只读复查 `GET` 一次，不重复提交 `POST`，也不猜测奖励；连接中断与非连接异常使用不同提示，均保留“领取结果尚未确认，未重复发送领取请求”。状态 `GET` 遇连接级错误最多补试一次。领取成功返回第几天与 `ladder` 中对应奖励文案；未绑定 Telegram 或未加入 `@Hollowapi` 时在签到状态中提示该条件，领取被站点以 Telegram 限制拒绝时提示先在网站完成绑定与加入；返回 Turnstile 相关错误时直接失败并提示到网站手动签到，不绕过验证码。
- 签到状态显示：未开放显示“当前未开放”；已签显示“今日已签到 · 连续 N 天”；可签显示“今日可签到 · 第 N 天（奖励）”，未满足 Telegram 条件时附加“需绑定 Telegram 并加入 @Hollowapi”。已签且服务端返回 `next_claim_sec` 时按其倒计时，否则按下一个 UTC 零点估算重置时间。
- 用量：有面板会话时并行读取 `GET /api/user/self` 与 `GET /api/user/daily-rewards`，按每 500,000 原始额度 = 1 USD 显示账户余额、累计使用、请求次数与每日签到窗口；仅 API key 时读取网关同源 `GET /api/usage/token/`（由网关地址去掉末尾 `/v1` 后拼接），不限额密钥只显示已用额度，不伪造余额。模型列表走 `GET /v1/models`。
- 离线测试 `test/hollowapi.test.mjs` 共 21 项，使用模拟响应与模拟浏览器求值，覆盖预设注册、精确登录链接 `https://hollowapi.cv/sign-up?aff=132m`、图标、浏览器刷新表达式与会话等待、设备 ID、密钥分页/创建/复查、签到状态与领取/复查/中断、Telegram 与 Turnstile 提示、用量换算、网关规则隔离、站点绑定变化、AbortSignal 中止和浏览器登录回调；未使用真实账号登录、领取或模型调用。真实账号的状态样例、领取响应、Telegram 服务端校验与 Turnstile 触发条件未在线验证；登录链接的注册落地效果也未实际访问验证。
