# 多站点 AI 面板：站点接口核对

对应项目：[magpie-plugin-ai-panels](https://github.com/Star7-Files-Hub/magpie-plugin-ai-panels)，当前文档版本 0.6.8。
以下保留 2026-12-12（北京时间）此前通过公开页面、前端脚本及未登录 GET 请求取得的核对记录，
当时没有使用账号凭据，没有执行实际签到 POST、邀请奖励领取或模型调用。
0.6.8 通过 453 项离线测试（22 个文件）。本版使用模拟接口验证，未连接主网关或用真实账号执行登录、签到及模型请求。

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

源码基线来自 [2228293026/magpie-plugin-xingchi](https://github.com/2228293026/magpie-plugin-xingchi) 提交
`5a641535c4ae2f55090ccee2184570772a8e3d9d`。现有实现的签到接口为
`GET/POST /api/v1/user/checkin`，浏览器登录页为 `https://xingchiapi.com/login`。
保留这一套接口及原有抽奖行为，已有离线回归覆盖。项目继续采用 [MIT License](../LICENSE)，保留原有版权声明。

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

## 结论和边界

OpenMinds、OmniAI、轻享 AI 与雍和 AI 的公开前端属于 Sub2API 面板体系，但每日领取使用
各站不同的独立路由与字段；预设同时绑定地址和签到适配器。NineK 使用独立面板，
网站 JWT、模型 API key 和签到路由均单独适配。替换域名只有在目标站同时采用相同
的登录、模型、签到路径与字段时才可沿用适配器。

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

六个 `auth.icon` 以资源文件随包携带，运行时不请求第三方图床。星驰使用
`https://xingchiapi.com/logo.svg`；OmniAI 使用用户提供的蓝紫渐变无限符号 PNG，替换此前与星驰
内容相同的 `https://sub.omniai.cc/logo.svg`。OpenMinds 的 PNG、轻享的 SVG、雍和的
PNG 从相应首页公开配置中的内嵌 Logo 提取；
NineK 使用其公开登录页面引用的 `https://ninek.eu.cc/ninek-logo.png`。
各站图标分别绑定到供应商自身的 `auth.icon`，仅用于识别相应站点，权利归各自权利人所有。

现有离线测试涵盖六站路由、账号隔离、Sub2API 令牌续期、NineK 网站会话与模型 key 分离、金额与连续天数、重复签到、错误响应、
API key 请求头、模型来源、分组和缓存隔离。真实账号的完整登录、领取和模型调用仍需
用户在相应供应商登录后验证，公开接口核对不能证明账号相关操作一定成功。

## 自动签到许可与宿主调度

插件注册 `auth.checkin` 钩子，没有独立定时器。站点「允许此站自动签到」和账号许可默认允许，
但 Magpie 原生 `settings.pluginCheckins[供应商 ID]` 缺省为关闭；宿主的 `checkinOff` 还可单独排除账号。
因此打开插件许可并不代表每日调度已启用。关闭任一许可或原生调度都会阻止自动执行，
账号卡片上的「立即签到」仍可手动操作当前账号。

Magpie 原生界面的入口为「供应商 → 编辑 → 高级 → 签到」。对应供应商存在已登录账号且插件提供
`auth.checkin` 时显示签到设置；启用「每日签到」后，通过「本供应商签到时间 → 独立时间（Own time）」
输入时间。六个预设均提供签到钩子，使用各自的原生时间设置。手动「立即签到」不受每日时间门槛限制。

宿主 `plugincheckins.js` 将 `checkinAtRow` 挂载到供应商编辑页；时间保存由原生
`POST /api/settings/checkin-at` 完成，字段为 `by`、`at` 与 IANA 时区 `zone`。
以 NineK 为例，`by` 为 `plugin:ninek`，时间写入 `checkinAtOf["plugin:ninek"]`，
需要保留独立时区时使用 `clockZones["checkinAtOf/plugin:ninek"]`；没有该时区记录时按宿主本地时区解释。
已设置的供应商时间覆盖全局 `checkinAt`；
由宿主原生调度解释并执行，插件没有第二套定时器，也不自动替用户选择时间或改写机器上的调度配置。

所核对的宿主 `workbuddy_checkin.go` 中，`keepCheckedIn` 启动约两分钟后进行首次轮询，随后每分钟检查是否到期；
实际执行还取决于每日时间门槛、当天记录和重试状态。`checkin.go` 在设定时间前跳过当天首次自动请求，
时间已过则可在启动或休眠恢复后补当日；不会回补历史日期。有效的当日领取记录会跳过，
失败由宿主重试，离线错误使用退避，插件返回的有效期也会影响下次尝试时间。
这些是公开宿主源码所示行为，不是准点执行保证，未通过运行中的网关实测。

「每日自动签到调度」窗口只读取宿主提供配置目录中的 `settings.json` 和当前账号标识，
综合站点许可、账号许可、原生调度及账号排除项，显示具体未启用原因或实际采用的每日执行时间与时区。
时间按 Magpie 保存的时区解释；不能读取设置或确认账号范围时显示「状态未知」。
该窗口不修改设置、不自行开启签到，也不将调度开启当作已领取的证据。离线测试覆盖缺省关闭、
各层关闭、账号隔离、有效时间、无效设置及读取失败，本次未重启或请求主网关验证调度。

## 按 API 密钥、模型或 API 路径设置请求头

插件级 `apiKeyHeaders` 和 `modelApiHeaders` 对六个预设共用。API 密钥按实际使用的 key 精确匹配，包含切换分组后选中的 key；站点级 key 规则按头名称与全局规则合并，同名头由站点规则覆盖。API 路径规则可按精确路径匹配，可选 HTTP 方法；完整 URL 规则会额外限定 origin。模型规则按请求体中的模型 ID 精确匹配，并优先于 API 路径规则。主模型请求、模型列表、网关用量以及工具能力探测都经过同一规则解析；NineK 使用 `/api/v1` 路径，须按实际路径填写规则。同类模型/API 规则中，账号保存的请求头覆盖插件全局规则中的同名头；`sites.<预设>.modelApiHeaders` 则为该预设替代全局模型/API 规则。规则头只加到已配置的模型网关 origin，面板登录和签到请求不使用它们。

供应商编辑页内嵌的「请求头」面板支持按 API 密钥、模型 ID 或 API 路径匹配。单条规则直接点「保存」；多条规则可先「暂存并继续添加」，最后统一保存。此面板与下述本地编辑器都修改插件请求头配置，不要求重新登录已有账号。

0.6.8 的请求头编辑器参照 [Magpie](https://github.com/yetone/magpie) 原生样式及七组请求头预设（MIT，见 LICENSE）。面板没有额外外框，名称和值使用细边框输入框。「{ }」展开编辑 JSON 对象和数组，折叠或保存时压缩为单行。预设仅补充缺少的字段或空值，保留手工填写的值。

隔离浏览器使用模拟的 Magpie 接口验证了 680px 浅色、720px 深色和 320px 窄屏布局，以及预设菜单、JSON 编辑、密钥遮盖、切换类型清空目标、暂存、编辑、取消、删除、合并保存、无效请求头和并发冲突提示。

Magpie 账号设置界面不提供已有账号 metadata 的任意 JSON 编辑入口。新增的 `scripts/request-headers-editor.mjs` 提供“API 密钥 / 模型 ID / API 路径”三种匹配方式，支持新增、编辑和删除规则。它编辑插件全局 `options.apiKeyHeaders` 与 `options.modelApiHeaders`，保留其他插件选项与其他插件登记项，写入前备份 `plugins.json`，并在请求头配置发生并发修改时拒绝覆盖。只提交其中一项规则时，会保留另一项配置；修改已有 key 的请求头不需要重新登录。列表遮盖显示 API 密钥，编辑时使用密码输入框。网页仅监听 `127.0.0.1`，使用随机会话令牌并在空闲超时后关闭。该编辑器不重写账号凭据，也不会主动重启 Magpie。

保存后的规则在宿主重新读取插件配置时生效。上游 `internal/plugin/store.go` 的 `hostPart` 将普通 provider 插件 options 纳入共享插件宿主状态，`checkList` 在配置变化后将宿主标记为过期；这可能触发自动重载，因此建议在没有进行模型请求时保存。尚未通过真实网关验证本机二进制的自动重载时机；若未自动更新，可在空闲时重新打开 Magpie。`magpie plugin list --json` 的 `loaded` 只说明配置对应的插件加载记录，不能证明当前运行的网关进程已经采用新代码或规则。

请求头规则解析的 Bun 离线测试覆盖实际 key、路径、方法、绝对 URL 主机隔离、精确模型 ID、非法头拒绝和优先级。编辑器的 Node 离线测试使用临时 `plugins.json`，覆盖 key 规则新增、修改、重命名和删除，以及模型/API 保存、备份、保留其他配置、并发冲突、非法请求头和 loopback 绑定；没有请求供应商网关。
