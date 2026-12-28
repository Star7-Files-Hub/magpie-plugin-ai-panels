# 多站点 AI 面板

`magpie-plugin-ai-panels` 为 Magpie / OpenCode 提供十一个独立的供应商预设。星驰、OpenMinds、OmniAI、轻享 AI、雍和 AI、NineK、NBAPI、Elysia、HollowAPI 和方舟Ai 支持 Magpie 原生签到；FreeGG 仅使用 API key，其中 FreeGG 的上下文窗口最多 180,000 token。原有 `xingchi` 账号与顶层选项继续兼容。

仓库：[Star7-Files-Hub/magpie-plugin-ai-panels](https://github.com/Star7-Files-Hub/magpie-plugin-ai-panels)。
基于 [2228293026/magpie-plugin-xingchi](https://github.com/2228293026/magpie-plugin-xingchi) 扩展，
采用 [MIT License](LICENSE)，保留原有版权声明。

## 站点预设（0.6.18）

| 预设 / 供应商 ID | 网关 | 每日签到方式 |
| --- | --- | --- |
| `xingchi` | `https://api.xingchiapi.com/v1` | `GET/POST /api/v1/user/checkin` |
| `openminds` | `https://openminds.one/v1` | `GET /claim/api/status`，`POST /claim/api/daily` |
| `omniai` | `https://sub.omniai.cc/v1` | `GET /api/checkin/status`，`POST /api/checkin` |
| `qingxiang` | `https://gogo.aiqingxiang.xyz/v1` | `GET /api/v1/check-in/status`，`POST /api/v1/check-in` |
| `yonghe` | `https://a.12300.top/v1` | `GET /api/checkin/status`，`POST /api/checkin` |
| `ninek` | `https://ninek.eu.cc/api/v1` | `GET/POST /api/user/check-in`，使用网站会话 JWT |
| `freegg` | `https://freegg.app/v1` | 仅支持 API key 登录，未接入签到 |
| `nbapi` | `https://nbapi.moyuhut.top/v1` | `GET /api/v1/user/daily-checkin`，`POST /api/v1/user/daily-checkin/claim` |
| `elysia` | `https://elysia.h-e.top/v1` | `GET/POST /api/user/checkin`，使用访问令牌与 `New-Api-User` |
| `hollowapi` | `https://hollowapi.cv/v1` | `GET /api/user/daily-rewards`，`POST /api/user/daily-rewards/claim`，使用访问令牌与 `X-Device-Id` |
| `arcabox` | `https://arcabox.org/v1` | `GET/POST /api/v1/user/checkin` |

十一个供应商的 Logo 随插件包加载，不依赖外部图床。OmniAI 使用用户提供的蓝紫渐变无限符号 PNG，Elysia 与 HollowAPI 使用站点公开的 `/logo.png`，方舟Ai（Arcabox）使用站点公开的 `/logo.svg`，其余图标取自对应站点的公开资源。

轻享 AI 的公开配置未填写 API Base，本预设按 Sub2API 的 `/v1` 约定提供默认值；尚未用该站 API key 验证模型请求。若你的账号显示不同地址，可在 `sites.qingxiang.baseUrl` 覆盖。

## 安装和更新

如果已经安装 `magpie-plugin-xingchi`，请先按下方迁移步骤停用旧版。添加插件、更新或保存选项可能重载共享插件宿主，请在模型请求空闲时操作。

### 从 GitHub 安装（推荐）

仓库已公开。在 Magpie 添加插件时填写 `Star7-Files-Hub/magpie-plugin-ai-panels`，也可以在终端执行以下命令。

```sh
magpie plugin add Star7-Files-Hub/magpie-plugin-ai-panels
```

已通过上述地址安装的用户，可在「插件 → 已安装」中找到「多站点 AI 面板」，检查更新并安装。若使用旧仓库或本地目录，请先停用旧条目，再添加这个 GitHub 来源。

### 从本地目录加载

克隆[公开仓库](https://github.com/Star7-Files-Hub/magpie-plugin-ai-panels)后，在 Magpie 中填写包含 `package.json` 的仓库根目录的绝对路径，或将下面的示例路径换成实际目录。

```powershell
magpie plugin add "D:\Plugins\magpie-plugin-ai-panels"
```

本地目录不会自动拉取 GitHub 的提交。更新时先拉取 `main` 分支，再在 Magpie 中重新加载插件。

### 添加账号

安装后默认注册十一个预设。若升级后没有看到 Elysia、FreeGG、NBAPI、HollowAPI 或 Arcabox，请检查插件选项中的 `presets` 数组。手动指定过该列表时，需要把 `"elysia"`、`"freegg"`、`"nbapi"`、`"hollowapi"` 和 `"arcabox"` 加入列表。已有账号可以继续使用。也可在终端选择相应供应商添加账号。

```sh
magpie plugin login qingxiang
magpie plugin login yonghe
magpie plugin login ninek
magpie plugin login freegg
magpie plugin login nbapi
magpie plugin login elysia
magpie plugin login hollowapi
magpie plugin login arcabox
```

### 从原星驰插件迁移

1. 备份 Magpie 配置目录，记下旧插件的选项，包括已启用预设、请求头规则和各站覆盖配置。
2. 在「插件 → 已安装」中先停用旧的 `magpie-plugin-xingchi` 条目及其本地副本，保留账号和凭据。
   确认旧条目已停用后，再选择上面的一种来源添加新版，避免两份插件同时注册同一供应商。
3. 将需要保留的选项合并到新插件。`presets` 和 `sites` 只保留本页列出的站点 ID。
   原来的供应商 ID 保持不变，已有账号可复用，不需要为更名而删除账号或重新创建 API key。
4. 确认新插件已启用、旧条目保持停用，按[自动签到与自定义时间](#自动签到与自定义时间)核对各站的 Magpie 原生设置。
   如旧网页登录会话已过期，再仅对对应账号重新登录。

旧插件的选项不会因包名改变而自动复制。迁移不会改动 Magpie 的签到开关和时间。

## 登录方式

星驰、OpenMinds、OmniAI、轻享 AI、雍和 AI、Elysia、HollowAPI 与方舟Ai 使用浏览器登录、API key 或网页令牌登录。
NineK 选择「GitHub / 浏览器登录」后，在 [NineK 登录页](https://ninek.eu.cc/login) 正常完成 GitHub 登录；插件只读取返回 NineK 站点后的会话。也可以选择「网页令牌」，填写 NineK 本地存储中的 `imageCreater_token`，并可选填现有模型 API key。网站 JWT 与模型 API key 分开保存：JWT 用于账号、余额和签到，API key 用于模型网关。未手动指定 key 时，插件优先复用可用的 `magpie` key，其次复用其他可用 key；仅在列表完整且没有可用 key 时，才在可用分组下创建 `magpie`。网站 JWT 过期后需要重新登录，不自动操作 GitHub，也不套用 Sub2API 的刷新令牌流程。

模型分别以各自的供应商 ID 显示。支持签到的十个站点都需要面板网页会话，单独的模型 API key 不包含签到令牌。

### Elysia 登录与签到

Elysia 的账号登录链接为 [https://elysia.h-e.top/sign-up?aff=qNIM](https://elysia.h-e.top/sign-up?aff=qNIM)。选择「Elysia LinuxDo / 浏览器登录（可自动签到）」后，请在弹出的页面**使用 LinuxDo 账号登录**；插件只读取返回 Elysia 站点后的用户 ID（`uid`），再通过该站页面会话获取访问令牌，并自动复用或创建模型 API key。

也可以选择「Elysia 网页令牌（可自动签到）」，填写 Elysia 访问令牌和用户 ID（登录后浏览器本地存储的 `uid`），可选填现有模型 API key。访问令牌通过 `GET /api/user/token` 获取，每次获取都会重新生成并使旧令牌失效；面板请求同时需要 `Authorization: Bearer <访问令牌>` 与 `New-Api-User: <uid>`。模型 API key 单独用于网关；未手动指定 key 时，插件优先复用可用的 `magpie` key，其次复用其他可用 key，仅在列表完整且没有可用 key 时才创建 `magpie`。网站访问令牌失效后（例如重新获取过令牌），需要重新使用 LinuxDo 账号登录或重新获取访问令牌。

面板登录和网页令牌登录提供每日签到所需的网页会话。Elysia 的签到接口为 `GET /api/user/checkin` 与 `POST /api/user/checkin`；奖励为站点配置的 `min_quota`–`max_quota` 原始额度随机整数，按站点显示比例每 500,000 原始额度为 1 火花。插件先读取签到状态，仅在明确可领取时领取一次；领取结果不明确或连接中断时只读复查状态，不重复提交领取，也不猜测奖励额度。当前只读核对的 `/api/status` 为 `turnstile_check: false`；若站点日后开启 Turnstile 人机验证，插件不会绕过，会提示到网站手动签到。模型列表走 `GET /v1/models`，密钥用量走 `GET /api/usage/token/`；有面板会话时，用量页读取 `/api/user/self` 与签到状态。

### HollowAPI 登录与签到

HollowAPI 的账号登录链接为 [https://hollowapi.cv/sign-up?aff=132m](https://hollowapi.cv/sign-up?aff=132m)，每日签到页面为 [https://hollowapi.cv/rewards](https://hollowapi.cv/rewards)。选择「HollowAPI 账号 / 浏览器登录（可自动签到）」后，请在弹出的页面**登录或注册 HollowAPI 账号**（可使用邮箱注册）；登录完成后插件会在页面上下文调用 `POST /api/user/auth/refresh` 读取会话访问令牌，并自动复用或创建模型 API key。前端只在内存保存访问令牌，依赖 `new_api_has_session` Cookie 刷新；插件不保存浏览器 Cookie，也不自动提交登录或注册表单。

也可以选择「HollowAPI 网页令牌（可自动签到）」，填写浏览器登录后由 `/api/user/auth/refresh` 返回的 `access_token`，可选填现有模型 API key。插件会复用浏览器会话中的设备 ID（`hollow_device_id` 本地存储或 `hollow_did` Cookie），没有时生成并保存 `dev_` 加 24 位十六进制的 `X-Device-Id`。面板请求同时发送 `Authorization: Bearer <访问令牌>` 与 `X-Device-Id`，不需要 `New-Api-User`。访问令牌只保存在页面内存中，重新登录或刷新页面后旧令牌可能失效，此时需要重新登录或重新获取令牌。模型 API key 单独用于网关；未手动指定 key 时，插件优先复用可用的 `magpie` key，其次复用其他可用 key，仅在列表完整且没有可用 key 时才创建 `magpie`。

面板登录和网页令牌登录提供每日签到所需的网页会话。HollowAPI 的每日签到接口为 `GET /api/user/daily-rewards` 与 `POST /api/user/daily-rewards/claim`（无请求体）；公开 `/api/status` 中旧接口的 `checkin_enabled` 为 `false`，插件不使用 `/api/user/checkin`。签到状态读取 `claimed_today`、`current_streak`、`next_claim_sec`、`next_day`、`ladder`、`telegram_linked`、`in_tg_channel` 与可选的 `astra` 额度。插件先读取签到状态，仅在签到开启且 `claimed_today: false` 时领取一次；领取结果不明确或连接中断时只读复查状态，不重复提交领取，也不猜测奖励额度。页面提示需先通过 [@Hollowapibot](https://t.me/Hollowapibot) 绑定 Telegram 并加入 [@Hollowapi](https://t.me/Hollowapi) 才能解锁奖励；插件在签到状态中提示该条件；领取被站点以 Telegram 限制拒绝时提示先在网站完成绑定与加入。当前只读核对的 `/api/status` 为 `turnstile_check: false`；若站点日后开启 Turnstile 人机验证，插件不会绕过，会提示到网站手动签到。模型列表走 `GET /v1/models`，密钥用量走 `GET /api/usage/token/`；有面板会话时，用量页并行读取 `/api/user/self` 与每日签到状态，余额按每 500,000 原始额度为 1 USD 显示。

### FreeGG 登录与上下文窗口

在 Magpie 中选择「FreeGG API key」，填入 [FreeGG](https://freegg.app/) 的模型密钥。插件通过 `GET /v1/models` 读取这把密钥可用的模型，通过 `GET /api/usage/token/` 查看额度。此预设不提供网页登录或签到开关。

### NBAPI 登录

NBAPI 现在支持三种登录方式：

- 「NBAPI 浏览器登录（面板会话）」：打开 [NBAPI](https://nbapi.moyuhut.top/) 面板，登录完成后插件读取面板会话，并自动复用或创建可用的模型 API key。
- 「NBAPI 网页令牌（面板会话）」：粘贴面板的 `auth_token`，可选填 `refresh_token` 和 API key。
- 「NBAPI API key」：直接填入模型密钥。

面板登录和网页令牌登录用于读取面板账号、分组、专属额度和会话续期，也提供每日签到所需的网页会话。NBAPI 每天每用户可签到一次，奖励为随机 5–20 整数额度，每日北京时间 00:00 重置。插件先读取签到状态，仅在状态明确显示未签到时领取；Magpie 提供总开关、账号独立开关并负责调度。领取连接中断时，插件只读复查签到状态；确认已签到后返回完成，不会再次提交领取，也不会猜测奖励额度。模型列表走 `GET /v1/models`，用量优先走 `GET /v1/usage`，失败时面板会话可回退读取 `/api/v1/auth/me`。

### 方舟Ai（Arcabox）登录与签到

方舟Ai（Arcabox）的账号登录链接为 [https://arcabox.org/register?aff=9JFMYW6PEDWA](https://arcabox.org/register?aff=9JFMYW6PEDWA)，网关为 `https://arcabox.org/v1`，面板为 `https://arcabox.org`。提供三种登录方式：

- 「方舟Ai 浏览器登录（可自动签到）」：在刚打开的浏览器窗口里使用该站支持的方式登录（公开配置仅启用 GitHub OAuth），插件读取返回站点后的面板会话，并自动复用或创建模型 API key。
- 「方舟Ai API key」：只填入模型密钥；可以调用模型和查询网关用量，但没有面板网页会话，无法签到或读取面板余额。
- 「方舟Ai 网页令牌（可自动签到）」：填写网页 `access_token`（浏览器 `localStorage.auth_token`），可选填 `refresh_token` 和已有 API key，以及该 API key 的额外请求头或按模型/API 路径的请求头。未手动指定 API key 时，插件沿用 Sub2API 面板的复用或创建流程，并为可用分组保存 key。

网页令牌登录会先通过 `GET /api/v1/auth/me` 校验会话；浏览器登录则在用户返回站点后直接读取页面保存的 `auth_token` / `refresh_token`，并同步可用分组与密钥。`access_token` 过期时使用 `/api/v1/auth/refresh` 续期并保存新令牌，插件会在面板会话到期前约 5 分钟自动续期。除签到接口 `GET/POST /api/v1/user/checkin` 使用 `arcaboxRequest` 严格校验 HTTPS、站点同源和接口路径，并在 401 或会话过期标记时最多续期重试一次外，账号、密钥、分组、用量回退和续期等其余面板请求沿用通用 Sub2API 面板流程。签到读取 `enabled`、`eligible`、`checked_in`、`date`、`entries`、`monthly_count` 等字段。插件先读状态，仅在活动开启、服务端标记 `eligible: true` 且当天未签时提交一次 `{}`；服务端的 `eligible` 为准，邀请或充值条件只用于说明跳过原因。领取到账金额只采纳当日 `entries` 的新增正差额，没有明确差额时不猜测额度；领取结果不明确或连接中断时只读复查状态，不重复提交领取。网页会话失效且续期失败时提示重新登录。积分签到 `/user/points/checkin` 是另一条接口，不纳入本插件签到。签到状态与字段依据公开前端脚本推断并用离线模拟验证，未使用真实账号在线验证。

用量优先读取 `GET /v1/usage`；网关用量不可用而有面板会话时，回退读取 `/api/v1/auth/me` 的 `balance` 与 `dedicated_balance`，并显示专属额度和签到状态。模型列表走 `GET /v1/models`。

仅 FreeGG 使用 **180,000 token** 的窗口上限。插件向 Magpie 提供模型配置和刷新模型列表时都会保留较小的有效窗口。例如，原为 1,050,000 的模型按 180,000 提供，原为 128,000 的仍为 128,000。插件不会截断请求正文。在 Magpie 中为单个模型或客户端（agent）手动设置的窗口可以覆盖插件值，请检查已有设置是否超过上限。

### 选择站点与覆盖地址

只启用部分站点时，在插件选项里设置 `presets`，例如：

```json
{
  "presets": ["xingchi", "freegg"],
  "sites": {},
  "historyPacking": true,
  "repackQuantum": 15,
  "codexAutoHandoff": false,
  "codexAutoOpen": true
}
```

从数组移除某个预设，或设置 `sites.<预设>.enabled: false`，即可不注册该供应商。
账号凭据仍由宿主管理。

需要覆盖域名等参数时，在 `sites` 中按站点单独配置：

```json
{
  "presets": ["xingchi", "openminds", "omniai", "qingxiang", "yonghe", "ninek", "freegg", "nbapi", "elysia", "hollowapi", "arcabox"],
  "sites": {
    "openminds": {
      "baseUrl": "https://openminds.one/v1",
      "panelBaseUrl": "https://openminds.one",
      "loginUrl": "https://openminds.one/login"
    },
    "omniai": {
      "baseUrl": "https://sub.omniai.cc/v1",
      "panelBaseUrl": "https://sub.omniai.cc",
      "loginUrl": "https://sub.omniai.cc/login"
    }
  }
}
```

`baseUrl` 是模型 API 地址，`panelBaseUrl` 是面板根地址，`loginUrl` 是浏览器登录页。
覆盖网关后若省略后两者，面板默认取网关去掉末尾 `/v1` 的地址；NineK 则去掉末尾 `/api/v1`。登录页默认取面板下的 `/login`。
所有预设的 `baseUrl`、`panelBaseUrl`、`loginUrl`，以及 NineK、Elysia 与 HollowAPI 站点地址和签到面板地址都必须使用 `https://`；明文 `http://`（包括回环地址）、内嵌账号密码以及不允许的查询参数或片段会被拒绝，并返回中文错误。`loginUrl` 允许查询参数，不允许片段。
新登录账号会绑定当时的站点地址，修改地址后需重新登录，防止将旧站凭据发往新站。
**只改域名不能适配任意站点**：还必须匹配对应的登录 API、签到路径和返回结构。
预设内部的 `panelKind: "ninek"` 选择 NineK 的独立面板流程，`panelKind: "elysia"` 选择 Elysia 的 New API 面板流程，`panelKind: "hollowapi"` 选择 HollowAPI 的面板流程，不能通过更换 Sub2API 预设的域名替代。

## 自动签到与自定义时间

除 FreeGG 外，其余十站都使用 **Magpie 原生签到**。通过浏览器或网页令牌登录支持签到的站点后，打开「供应商 → 编辑 → 高级 → 路由」。在「会话保持」下方的「签到」区开启「每日自动签到」。也可以在「用量」页该站第一个账号的卡片上点「自动签到」。两处控制同一个站点总开关，各站独立，默认关闭。

Magpie 负责显示开关、保存账号选择和安排签到时间。插件提供 `auth.checkin`，供 Magpie 按账号调用。如果整个签到区都没显示，先确认该站已有登录记录，且 Magpie 内置的「预热与签到」已启用。

只有勾选「使用」的账号会列入签到。Magpie `v0.1.6343` 原版在同站有两个或更多这样的账号时显示独立开关。[可选的 Magpie 编辑页补丁](https://github.com/Star7-Files-Hub/magpie-plugin-ai-panels/blob/main/compat/README.md) 让单账号也显示独立开关，并修复同名供应商卡片找不到签到设置的问题。补丁需要应用到 Magpie 主程序，单独升级插件不会改变显示规则。

| 需要做什么 | 在 Magpie 中操作 |
| --- | --- |
| 单独设置本站时间 | 开启「每日自动签到」，在「此服务商的签到时间」选择「单独时间」，填写每天开始尝试的时间。其他站点不受影响。 |
| 只让部分账号自动签到 | 在账号旁选择「关闭」或「开启」。关闭站点总开关会保留账号选择，重新开启后按原选择执行。 |
| 手动签到一个账号 | 在「供应商 → 编辑 → 高级 → 路由 → 签到」的「立即签到」一行点击「签到」。有多个账号时可指定账号。手动签到不受每日时间和原生账号开关限制，也不会改变开关。 |
| 批量签到 | 在「用量」页点该站的「立即签到」。Magpie 会处理本站待签账号，跳过已从每日签到中排除的账号。 |

选择「跟随所有服务商」时，本站使用「所有服务商的签到时间」。两处均未指定时间时，Magpie 从北京时间 00:00 起尝试。固定时间按保存的时区解释，未保存时区时使用运行 Magpie 的设备时区。账号卡片上的「每日自动签到调度」只显示设置和未启用的原因。当天有没有领到奖励，请看「每日签到」或「每日领取」和 Magpie 的签到记录。

自动签到需要 Magpie 运行。错过设定时间后，Magpie 恢复运行时可以补签当天，不补往日。Magpie 负责去重、重试和复查，插件只在 Magpie 调用 `auth.checkin` 时按站点协议签到。如果站点在北京时间中午前返回「已签」，但 Magpie 尚未记录当日领取，Magpie 可能稍后复查。网页会话失效且无法续期时，需要重新登录。

### 旧版曾关闭签到的站点或账号

如果升级前在旧版插件里关闭了某个站点或账号的签到，要重新参与签到，请使用一次性选项「恢复跟随 Magpie 每日签到」。站点在供应商编辑页开启该选项并保存，账号在对应的用量卡片上操作。若两处都关闭过，请分别恢复。其他站点和账号无需操作。

恢复前，旧设置会阻止相应站点或账号的自动和手动签到。恢复只解除旧限制，不会立即领取或打开 Magpie 的开关。以后直接用 Magpie 管理签到即可。

## 站点选项

各站 `sites.<预设>` 可用选项：

| 选项 | 用途 / 默认值 |
| --- | --- |
| `enabled` | 是否注册该供应商，默认 `true` |
| `baseUrl` / `panelBaseUrl` / `loginUrl` | 覆盖预设地址；必须是 HTTPS URL，明文 `http://`、内嵌账号密码及不允许的查询参数或片段会被拒绝 |
| `apiKeyHeaders` | 按 API key 指定额外请求头，见下一节 |
| `modelApiHeaders` | 按模型 ID 或 API 路径指定额外请求头；顶层设置跨所有预设共用，见下节 |
| `userAgent` | 共用原有 UA 预设或完整 UA；每 key 的 `User-Agent` 优先 |
| `gatewayCompatibility` | 星驰的协议字段与客户端兼容处理，星驰默认 `true`，其余默认 `false` |
| `historyPacking` | 动态历史合并，默认跟随 `gatewayCompatibility` |
| `repackQuantum` | 模型历史重新归档时的稳定边界粒度，默认 `15`，只接受 1–60 的整数 |
| `probeTools` | 是否发送工具能力探测请求，星驰默认 `true`，其余默认 `false` |
| `lottery` | 星驰自动抽奖与开盲盒，默认 `true`。仅星驰生效 |

旧的顶层 `baseUrl`、`userAgent`、`historyPacking` 等站点选项只作用于星驰；
同名 `sites.xingchi` 配置优先。顶层 `apiKeyHeaders` 和 `modelApiHeaders` 则供全部十一个预设使用，
分别按实际 API key、模型 ID 或 API 路径选择。Codex 自动续接仍是原有星驰功能，使用顶层开关。

## 按模型或 API 设置请求头

在供应商编辑页打开「请求头」面板，选择「匹配对象」。切换类型会清空原目标。

| 匹配对象 | 如何选择 |
| --- | --- |
| 模型 ID | 下拉选择本站近 30 天使用过的模型、已配置的模型或内置模型。候选项并非当前密钥的完整可用模型清单。 |
| API 路径 | 从「通用路径」选择路径，或从站点分组选择完整 URL，仅对该站生效。可另选 HTTP 方法。 |
| API 密钥 | 填入实际使用的密钥，输入内容会被遮盖。 |

模型或路径不在列表中时，选「自定义…」即可补充。Magpie 无法提供近期用量时，仍可选择已配置的模型和内置模型。

请求头面板沿用 [Magpie](https://github.com/yetone/magpie) 原生请求头的布局和配色。点「+ 添加请求头」逐行填写名称和值，用「×」移除一行。点「{ }」展开多行编辑器，JSON 对象和数组在折叠或保存时会压缩为单行。

「预设」提供 Codex CLI、Gemini CLI、OpenCode、Kilo Code、Cline、Roo Code 和 Cherry Studio 七组请求头，只补充缺少的字段或空值，保留已填写的值。选中预设不会立即写入配置。填写一条规则后点「保存」即可写入；多条规则可先点「暂存并继续添加」，最后统一保存。

`models` 按完整模型 ID 匹配，`apis` 按请求路径匹配，可加 HTTP 方法。全局规则由十一站共享，使用完整 URL 可以将路径规则限定到一个站点。

```json
{
  "modelApiHeaders": {
    "apis": {
      "POST /v1/responses": { "X-Route": "responses" },
      "POST /v1/chat/completions": { "X-Route": "chat" },
      "POST https://ninek.eu.cc/api/v1/responses": { "X-Route": "ninek-responses" }
    },
    "models": {
      "model-id": { "X-Model-Route": "special" }
    }
  }
}
```

HTTP 方法可以省略，例如 `"/v1/messages"`。路径、方法和模型 ID 都是精确匹配；查询参数不参与匹配。模型规则优先于 API 路径规则，因此当两者设置同名请求头时使用模型规则的值。使用带主机的完整 URL 时，只会匹配该站点的同 origin 请求。每个值必须是字符串；`Host`、`Content-Length` 等传输层请求头不允许设置。
NineK 的网关带有 `/api` 前缀。添加 Responses 规则时，可选择 `/api/v1/responses` 和 `POST`。

规则修改保存在插件配置里，作用于现有账号，不用重新登录；在 Magpie 重新载入插件配置后生效。
保存会重载共享插件宿主，其他正在使用该宿主的供应商请求也可能短暂中断；请在没有进行模型请求时保存。内嵌面板不会主动重启 Magpie。

如果当前 Magpie 版本没有显示内嵌面板，也可以使用本地编辑器。它会先为 `plugins.json` 留下备份：

进入 `magpie-plugin-ai-panels` 的实际安装目录后，在 PowerShell 执行：

```powershell
npm run headers -- --config "$env:USERPROFILE\.config\magpie\plugins.json"
```

Windows 也可以双击插件目录中的 `scripts/open-request-headers.cmd`，会启动编辑器并打开浏览器。
使用命令行时增加 `--open` 也能自动打开页面。

编辑器启动一个仅监听本机 `127.0.0.1` 的临时网页，并在终端输出带会话令牌的地址。
本地编辑器也可下拉选择模型 ID 或 API 路径，支持「自定义…」。模型候选来自已配置的规则和内置模型，不读取 Magpie 近期用量。选择目标或输入 API 密钥后，填写请求头并点击「保存规则」。
已有规则提供“编辑”和“删除”按钮，修改已登录账号的 API key 请求头不需要重新登录；密钥在列表中遮盖显示。
结束时点“关闭设置页”或等待 15 分钟空闲超时。若 Magpie 使用自定义配置目录，
把 `--config` 后的路径改为其中的 `plugins.json`。

编辑器修改插件全局 `apiKeyHeaders` 和 `modelApiHeaders`，保留其他选项与账号凭据。
同类模型/API 规则中，账号登录时另存的请求头覆盖全局规则的同名头。
`sites.<预设>.modelApiHeaders` 会为该预设替代全局模型/API 规则；没有站点覆盖时使用全局规则。

## 按 API key 设置请求头

API key 和网页令牌登录表单新增“此 API key 的额外请求头（JSON，可选）”。例如：

```json
{
  "User-Agent": "my-client/1.0",
  "X-Channel": "channel-a"
}
```

字段值使用该站要求的实际值；以上仅展示格式。留空保持默认行为。配置跟随本次登录的
API key 保存到账号元数据，模型调用、模型列表、网关用量和开启后的工具探测都会携带。
网页登录和签到请求使用网页令牌，不携带这些 API key 请求头。

浏览器登录得到的 key、已有账号或其他分组 key，可以在上述本地编辑器选择“API 密钥”直接新增或修改。
也可以在插件选项顶层指定，规则对十一个预设都有效，只匹配实际使用的 key。

```json
{
  "apiKeyHeaders": {
    "REPLACE_WITH_YOUR_API_KEY": {
      "User-Agent": "my-client/1.0",
      "X-Channel": "channel-a"
    }
  }
}
```

需要限定站点或覆盖全局同 key 的请求头时，可使用 `sites.<预设>.apiKeyHeaders`：

```json
{
  "sites": {
    "openminds": {
      "apiKeyHeaders": {
        "REPLACE_WITH_OPENMINDS_API_KEY": {
          "User-Agent": "my-client/1.0",
          "X-Channel": "channel-a"
        }
      }
    },
    "omniai": {
      "apiKeyHeaders": {
        "REPLACE_WITH_OMNIAI_API_KEY": {
          "X-Channel": "channel-b"
        }
      }
    }
  }
}
```

站点配置按 key 和请求头名称与全局配置合并；同名头使用站点的值，其余全局 key 和头保留。
修改已有选项时合并上述字段，保留自己需要的其他开关。请求头名不区分大小写；
合并时，请求原有头先作为基础，再依次合并账号/API key 头、API 路径规则和模型规则；模型规则覆盖同名 API 路径头。`modelApiHeaders` 中同类规则按账号保存的值覆盖插件全局规则。
分组切换后按实际分组 key 重新选择，不把主 key 的专属头复制给其他 key。
显式设置的 `User-Agent` 不会再被 UA 白名单或自动回退覆盖。
对星驰的 GPT/Codex 模型，如果要手动设置 `User-Agent`，版本至少使用
`codex_cli_rs/0.178.0`；截图中的 `codex_cli_rs/0.167.0` 会被星驰返回 403。只需要
添加 `originator: codex_cli_rs` 时，可以不填写 `User-Agent`，插件会自动使用当前版本。

仅接受 JSON 对象和字符串值，拒绝非法头、换行及 `Host`、`Content-Length` 等传输层头。
含自定义头的网关请求和带会话的面板请求不会自动跟随重定向；账号头只用于配置的网关来源。
插件配置中的 key 和头值应按凭据管理，校验错误不会回显 API key。

## 站点差异与验证范围

- 星驰由 Magpie 按账号调用签到。签到成功或确认当天已签后会调用 `drainLottery` 清空已积累的抽奖票和盲盒（单次签到上限 20 次动作）；刷新用量时也会按消费增长或待办调用 `tickLottery` 单步抽奖或开盲盒。协议改写、分组和历史合并沿用原有逻辑。
- OpenMinds 的每日领取依赖 `enabled`、`claimed_today`、`available`，余额已满时不领取。
  邀请奖励接口 `/claim/api/rewards` 不属于每日签到，不会自动调用。
- OmniAI 的签到使用 `enabled`、`checked_in`、`can_checkin`、`streak`、`next_reset_at`，
  同步连续签到天数和下次重置时间；HTTP 409 按当天已签处理。
- 轻享 AI 的签到使用 Sub2API 面板会话与 `GET /api/v1/check-in/status`、`POST /api/v1/check-in`，读取
  `checked_in_today`、`today_reward`、`current_streak`，领取金额取 `reward_amount`。
- 雍和 AI 的签到使用 Sub2API 网页会话与独立 widget 路由
  `GET /api/checkin/status`、`POST /api/checkin`，读取 `checked`、`today_amount`、`streak`。
- 方舟Ai（Arcabox）沿用 Sub2API 面板会话与 `GET /api/v1/user/checkin`、`POST /api/v1/user/checkin`，
  读取 `enabled`、`eligible`、`checked_in`、`date`、`entries`、`monthly_count`、`registered_date`、
  `recharge_required`、`qualifying_recharge` 等字段。只有活动开启、`eligible: true` 且当天未签时才提交一次
  `{}`；领取后只按当日 `entries` 的新增正差额报告到账，不猜测奖励。401 时最多续期一次并重试，失效后提示重新登录；
  领取结果不明确或连接中断时只读复查，不重发领取。`/user/points/checkin` 积分签到不接入。
- NineK 使用独立面板和 `/api/v1` 模型网关，`panelKind: "ninek"` 分别处理网站 JWT 与模型 API key。
  签到调用 `GET/POST /api/user/check-in`，读取 `enabled`、`checkedIn`、`rewardAmount`、`minAmount` 与 `maxAmount`；
  JWT 过期后要求重新登录。它不使用 Sub2API 分组缓存或 refresh 接口，也不会自动登录 GitHub。
- FreeGG 按密钥查询模型和用量。若站点提供账户余额，优先显示账户余额。不限额密钥没有账户余额信息时只显示已用额度。用量查询失败时直接显示错误。
- FreeGG 的公开状态当前返回 `checkin_enabled: false`，因此 `/api/user/checkin` 不是可用的签到入口。站点所说的“登录即送”对应 New API 的 Daily Allowance：面板会话每天首次打开时按站点设置发放额度，不是 API key 能调用的手动签到。当前预设仍只使用模型 API key，不注册网页登录或签到钩子。
- Elysia 使用 New API 面板与 `panelKind: "elysia"`，模型网关为 `https://elysia.h-e.top/v1`。
  签到调用 `GET/POST /api/user/checkin`，读取 `enabled`、`min_quota`、`max_quota`、`checked_in_today`、
  `total_checkins`，领取奖励取 `quota_awarded`；面板请求需要访问令牌与 `New-Api-User`。每 500,000 原始额度显示为 1 火花。
  密钥列表按分页返回的唯一有效 ID 计数判断是否完整；异常分页、重复页或格式异常时不会误判为“未创建新密钥”，创建后复查异常会单独提示密钥已创建但重新读取失败。
  领取连接中断仅对连接级异常使用该提示，非连接异常单独提示请求异常，均保留“领取结果尚未确认，未重复发送领取请求”。CDP 超时只匹配完整错误消息 `CDP timed out`。
  网站访问令牌失效或需要 Turnstile 时提示重新登录或到网站手动签到，不绕过验证码。
- HollowAPI 使用 `panelKind: "hollowapi"`，模型网关为 `https://hollowapi.cv/v1`，账号登录链接严格为 `https://hollowapi.cv/sign-up?aff=132m`。
  每日签到调用 `GET /api/user/daily-rewards` 与 `POST /api/user/daily-rewards/claim`（无请求体），读取 `claimed_today`、`current_streak`、`next_claim_sec`、`next_day`、`ladder`、`telegram_linked`、`in_tg_channel` 与可选的 `astra`；旧 `/api/user/checkin` 在公开状态中为 `checkin_enabled: false`，不使用。
  浏览器登录在页面上下文调用 `POST /api/user/auth/refresh` 读取 Cookie 会话，访问令牌只在页面内存中；插件保存访问令牌和设备 ID，不保存浏览器 Cookie，也不提示 refresh token。
  面板请求发送 `Authorization: Bearer <访问令牌>` 与 `X-Device-Id`，不发送 `New-Api-User`。
  领取结果不明确或连接中断时只读复查状态一次，不重复提交领取，也不猜测奖励；状态 GET 遇连接级错误最多补试一次。签到状态在未绑定 Telegram 或未加入 `@Hollowapi` 时显示提示，领取被站点以 Telegram 限制拒绝时提示先在网站完成绑定与加入；Turnstile 人机验证不绕过，直接提示到网站手动签到。
  密钥列表按分页返回的唯一有效 ID 计数判断是否完整；异常分页、重复页或格式异常时不会误判为“未创建新密钥”，创建后复查异常会单独提示密钥已创建但重新读取失败。每 500,000 原始额度显示为 1 USD；有面板会话时并行读取 `/api/user/self` 与每日签到状态，仅 API key 时读取 `GET /api/usage/token/`，不限额密钥只显示已用额度。
- OpenMinds、OmniAI、轻享 AI、雍和 AI 与方舟Ai 的网关用量接口不可用时，有网页会话的账号回退读取面板余额和签到状态。
  没有网页会话时显示用量接口错误，不影响模型请求。
- OpenMinds 和 OmniAI 默认保留调用方的 Responses / Messages 字段及 Claude system，
  模型列表使用站点实际返回值，不显示星驰静态兜底目录。

公开页面与脚本核对记录见 [站点接口核对](docs/site-compatibility.md)。

0.6.18 新增 HollowAPI 与方舟Ai（Arcabox）预设与原生签到，29 个测试文件共 602 项离线测试全部通过。HollowAPI 的浏览器会话刷新表达式、会话等待、设备 ID、访问令牌、密钥选取、签到与用量均用模拟浏览器求值和模拟响应验证；并验证账号登录链接严格为 `https://hollowapi.cv/sign-up?aff=132m`，补充分页边界/复查、连接中断不重复领取、Telegram 与 Turnstile 提示、站点绑定变化和中止等离线回归。新增 `test/arcabox.test.mjs` 覆盖精确邀请注册链接 `https://arcabox.org/register?aff=9JFMYW6PEDWA`、三种登录方式、面板请求与刷新、密钥流程、签到状态解析与边界、连接中断复查、AbortSignal、用量回退和模型列表；`npx --yes bun run build:panel` 构建通过。未使用真实账号登录、签到或模型调用。

0.6.17 新增 Elysia 预设与原生签到，27 个测试文件共 556 项离线测试全部通过。Elysia 的浏览器登录、访问令牌、密钥选取、签到与用量均用模拟 CDP 和模拟响应验证；并补充 HTTPS 地址校验、星驰 Responses 连接中断不重发、Elysia 密钥对象响应兼容、分页边界/复查/中止与 CDP 超时等离线回归。未使用真实账号登录、领取或模型调用。

0.6.12 的 25 个测试文件共 489 项离线测试全部通过，加入星驰上游的新客户端身份、GPT-6.3 Astra 参数、连接级单次重试（后续版本已取消 Responses POST 的连接级自动重发）、稳定历史归档边界，以及自定义请求头覆盖自动 UA 的回归验证。FreeGG 和其他站点仍只用模拟接口验证，不能证明真实密钥的模型权限或可用额度。

0.6.10 通过 22 个文件中的 463 项离线测试，合入星驰签到后自动清票与开盲盒（`drainLottery`）及用量驱动单步抽奖（`tickLottery`）。此前 0.6.9 已在隔离的 Magpie 插件宿主和模拟站点验证六站的签到与旧设置迁移，并用 Magpie 原生界面代码验证站点开关、账号选择和独立时间。未连接主网关，也未用真实账号验证定时触发和领取。

旧版 0.6.8 通过 22 个测试文件中的 453 项离线测试。该版请求头面板还在隔离浏览器中通过了 680px 浅色、720px 深色及 320px 窄屏检查，覆盖三种匹配模式、预设合并、JSON 编辑、规则暂存与保存、错误提示和并发冲突。验证使用模拟的 Magpie 接口，未连接主网关、登录真实账号、请求模型或实际签到。

以下原有章节主要说明**星驰预设**的行为，其中实测数据为保留的历史记录，
不代表当前版本重新请求过主网关，也不代表其他站点采用相同的额度规则或限制。

## 星驰的三种登录方式

按前文安装后，`magpie plugin login xingchi` 会让你选择登录方式，模型仍以 `xingchi/gpt-5.6` 这样的 ID 出现：

| 方式 | 怎么填 | 能用模型 | 能自动签到 |
| --- | --- | --- | --- |
| **Xingchi 浏览器登录** | 点一下，在弹出的浏览器里登录 | ✅ | ✅ |
| **Xingchi API key** | `sk-…` | ✅ | ❌ |
| **Xingchi 网页令牌** | 浏览器里的 `access_token` | ✅ | ✅ |

要自动签到，请在 Magpie 打开星驰的「自动签到」，并确认该账号未被排除。

### 浏览器登录（推荐）

选「Xingchi 浏览器登录」后，插件会起一个独立的 Chrome / Edge 窗口并打开
<https://xingchiapi.com/register?aff=Q7WG5PLSS9H5>。你在那个窗口里正常登录（邮箱密码 + Turnstile，
或者 linux.do / GitHub 第三方登录都行），**登录完插件自动接手**，不用复制任何东西。

插件做的是：给浏览器开一个调试端口，用 CDP 读页面里的
`localStorage.auth_token` / `refresh_token`，再拿这个会话去面板的
`/api/v1/keys` 挑一把（或新建一把）API key 供网关用。整个过程不需要你的密码。

轻享等站点若限制页面 JavaScript 访问 `localStorage`，插件先通过 Chrome DevTools 的
DOM Storage 接口读取登录页所属源的会话，仅在同源页面且该接口不可用时才回退到 JavaScript。
这修复了登录时报 `SecurityError: Failed to read the 'localStorage' property from 'Window'`
并被误判为登录失败的问题。页面持续限制存储时会等待当前登录流程结束，随后提示在浏览器完成验证、重载页面，或改用网页令牌登录。

每次登录都会创建全新的独立浏览器 profile，存放在以下目录的 `login-*` 子目录中：

| 平台 | 路径 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\magpie\xingchi-browser` |
| macOS / Linux | `~/.config/magpie/xingchi-browser` |

每次都需要在新窗口里登录或选择账号，避免添加账号时自动接收上次的登录状态。
窗口关闭后会尝试删除本次临时 profile；旧版本留下的 profile 不会被复用。
已添加到 Magpie 的账号凭据仍各自保存，不受临时 profile 清理影响。可以用环境变量改：

- `XINGCHI_BROWSER` —— 指定浏览器可执行文件（默认自动找 Chrome / Edge）
- `XINGCHI_PROFILE` —— 指定临时 profile 的父目录，每次登录仍创建新的 `login-*` 子目录

### 为什么签到不能只靠 API key

签到接口在面板的 `/api/v1/user/checkin` 下，鉴权走的是**网页登录的 JWT**，
不是 API key（拿 API key 去调会被判成 `INVALID_TOKEN`）。而面板登录被
Cloudflare Turnstile 挡着，程序化提交会被拒（`turnstile verification failed`），
所以要么用真浏览器登录（上面的浏览器登录），要么手动复制一次令牌（网页令牌方式）。

### API key 必须绑定分组

面板里的 API key 必须挂在一个分组（group）上，否则网关直接回 403：

```
{"error":{"message":"API Key is not assigned to any group and cannot be used.
 Please contact the administrator to assign it to a group.","type":"permission_error"}}
```

浏览器登录时插件会自己处理这件事：

1. 先看面板里现有的 key，**只挑已经绑定分组的**；
2. 没有的话，从 `/api/v1/groups/available` 取一个可用分组；
3. 如果有一把插件自己建的（名字是 `magpie`）没绑分组，给它补上分组；
4. 都没有就新建一把，**并且带上 `group_id`**。

### 多账号

同一个供应商可以登录多个账号，每个账号单独记一套凭据：

```sh
magpie plugin login xingchi   # 再来一次，用另一个账号登录
```

插件会把面板里的邮箱作为账号标识（`accountId`）交给 magpie，所以不同邮箱的
登录会被存成不同账号，在供应商页和路由组里可以分别选、分别签到、分别看额度。
用同一个邮箱重复登录则是替换掉原账号。

### 专属额度

通过「Xingchi 浏览器登录」或「Xingchi 网页令牌」登录后，可在账号用量卡片查看专属额度。只用 API key 登录的账号无法读取专属额度。

### 每日签到

星驰和其他九站共用 Magpie 的原生签到流程。开关、单账号手动签到和定时设置见[自动签到与自定义时间](#自动签到与自定义时间)。

**取令牌**：先在浏览器登录 <https://xingchiapi.com/dashboard>，然后在控制台执行

```js
copy(JSON.stringify({
  access_token: localStorage.getItem("auth_token"),
  refresh_token: localStorage.getItem("refresh_token"),
}))
```

把复制到的 JSON 整块粘进「网页 access_token」那一栏即可；`refresh_token` 会
一并带出来（留空也能签，只是会话过期后要重新登录）。API key 那栏可以留空，
插件会用会话去面板的 `/api/v1/keys` 里自动挑一把现成的，没有就建一把。

```sh
magpie plugin login xingchi   # 选「Xingchi 网页令牌」
```

之后：

```sh
magpie quota        # 额度窗口上会多一个「每日签到」条目
```

面板接口实测：

| 接口 | 返回 |
| --- | --- |
| `GET /api/v1/user/checkin` | `{ enabled, claimed_today, amount, total_count, total_amount }` |
| `POST /api/v1/user/checkin` | `{ status: { … }, amount }` |
| 重复领取 | `{ code, message, reason: "CHECKIN_ALREADY_CLAIMED" }` |

插件把结果映射成 magpie 的签到语义：

| 面板状态 | outcome |
| --- | --- |
| `enabled: false` | `inactive`（站点没开签到活动） |
| `claimed_today: true` | `done`（今天已签，带累计次数） |
| 领取成功 | `claimed`（带 `credit` 额度与 `streak` 累计次数） |
| `CHECKIN_ALREADY_CLAIMED` | `done` |
| 会话过期且 refresh_token 也失效 | `failed`（提示重新登录） |

会话过期时插件会用 `refresh_token` 调 `POST /api/v1/auth/refresh` 换一张新令牌，
并把它写回账号，所以正常情况下不会中途掉线。浏览器登录的账号还挂了 magpie 的
`auth.refresh` 钩子：令牌快过期时 magpie 会主动续期并写回。

### 转盘抽奖 + 开盲盒

星驰面板还有转盘抽奖和开盲盒：每消耗 500 额度得 1 次抽奖机会，每周一 0 点
（北京时间）清零，不抽就浪费；转盘每次 5% 概率给「盲盒次数+1」。

插件同时支持**签到后清票**与**按消耗驱动单步抽奖**：

- 每日签到成功（`claimed`）或确认当天已签（`done`）时，自动调用 `drainLottery` 清掉已确认存在的抽奖票和盲盒（优先开盲盒，再抽转盘，单次签到上限 20 次动作，8 秒超时，失败不打断签到结果，有动作时在签到消息后附加 `签到后清票：抽奖 X 次，盲盒 Y 个`）。
- 账号累计消费增长时检查新机会；已确认的剩余票和盲盒继续作为待办处理。
  没有新消费或待办时使用缓存，每 30 分钟最多刷新一次显示状态；刷新发现的次数也会加入待办。
- 每次最多做一个动作（开一个盒 / 抽一次），**因新消费触发**时两次之间至少间隔
  **2 小时**。
- 已经确认存在的剩余票/盒是待办，用 **3 分钟**短间隔尽快清空，避免拖到周一清零前抽不完。
- 面板「约 2 分钟后计入」：消费后立刻查可能还没发新票，没抽到时最多再确认一轮，
  之后才把消费记下不再追（多半是订阅计费不计入抽奖）。
- 状态落在 `xingchi-lottery-gate.json`，进程重启也不会同一秒连抽；多账号各记各的。
- 同账号的并发请求串行处理，多账号共享状态读取并原子保存；网络失败保留待办和消费检查点。
- 抽奖与面板额度读取、令牌续期共用 3 秒预算，抽奖超时仍返回已读取的额度。

账号用量卡片显示「可抽 N 次 · 待开盲盒 M 个」，抽完显示「本周已抽完（共 N 次）」。

面板接口：

| 接口 | 返回 |
| --- | --- |
| `GET /api/v1/lottery` | `{ enabled, available_tickets, available_blind_boxes, daily_limit, draws_today, reset_at, prizes, recent_draws }` |
| `POST /api/v1/lottery/draw` | `{ prize_kind, prize_amount, available_tickets, available_blind_boxes, … }` |
| `GET /api/v1/lottery/blind-box` | `{ enabled, available, prizes, wheel_chance, reset_at }` |
| `POST /api/v1/lottery/blind-box/open` | `{ prize_kind, prize_amount, available }` |

奖品种类 `prize_kind`：`balance`（余额）、`dedicated`（专属额度）、`blind_box`
（盲盒次数+1）。错误码：`LOTTERY_NO_TICKET` / `LOTTERY_DAILY_LIMIT` /
`LOTTERY_BUSY`（自动退避重试）/ `BLIND_BOX_NO_CHANCE`。抽奖失败不影响额度展示。

## 选 UA

网关按 UA 第一段放行客户端，UA 就是「用哪个客户端身份访问网关」：

```sh
magpie plugin options magpie-plugin-ai-panels '{"userAgent":"claude"}'
```

可用预设：`opencode`（默认）、`claude`、`cline`、`cursor`、`omp`、`pi`、`kilo`、`roo`，
也可以直接给完整的 UA 字符串。不选时保留上游 agent 自带的 UA（若在白名单里）。
详见下面的「User-Agent 白名单」。

## 网关限制与本插件的处理

### 1. User-Agent 白名单

网关按 UA 的**第一段**（`/` 之前）判定客户端。实测规则：

- 只看第一段，版本号不参与校验（`opencode/任意版本` 都放行，`zzz/1.0` 被拒）；
- 大小写不敏感（`OPENCODE/1.0` 与 `opencode/1.0` 都放行）；
- 必须是 `<token>/…` 的形式，单独的 `opencode` 被拒。

实测放行的 token：

`claude-cli`、`claude-code`、`opencode`、`omp`、`pi`、`cline`、`cursor`、`trae`、
`qoder`、`minis`、`zcode`、`hermes`、`hermes-agent`、`workbuddy`、
`deepseek-harness`、`kilo-code`、`roo-code`

其余（例如 Bun 默认的 `Bun/1.4.2`）返回 403：

```json
{"error":{"code":"client_not_allowed","message":"本站仅支持编程客户端使用：…"}}
```

网关自报的支持列表（Codex、Kilo、Roo、Copilot、Grok）与实际放行集**不一致**：
`codex_cli_rs`、`kilo`、`roo`、`copilot`、`grok-cli` 实测都被 403 拒绝。

#### 选 UA

UA 就是「用哪个客户端身份访问网关」，所以插件把它做成可选项：

```sh
# 预设名（客户端名 + 该客户端的真实版本格式）
magpie plugin options magpie-plugin-ai-panels '{"userAgent":"claude"}'

# 或完整的 UA 字符串
magpie plugin options magpie-plugin-ai-panels '{"userAgent":"claude-cli/2.1.327 (external, cli)"}'
```

可用预设：

| 预设 | 实际发送的 UA |
| --- | --- |
| `opencode`（默认） | `opencode/1.19.6` |
| `claude` | `claude-cli/2.1.327 (external, cli)` |
| `cline` | `Cline/3.0.74` |
| `cursor` | `Cursor/1.0.3` |
| `omp` | `omp/18.22.2` |
| `pi` | `pi/1.5.2 (darwin; node; arm64)` |
| `kilo` | `kilo-code/7.8.27` |
| `roo` | `Roo-Code/3.0.0` |

每个预设的客户端名和版本号都取自该客户端自己（npm 上的当前版本 /
客户端自己的 UA 构造代码），不是随手编的。

不选时的行为：

- 上游 agent 自带的 UA 若在白名单里就**原样保留**（例如 Claude Code 的
  `claude-cli/2.1.327 (external, cli)`），网关看到的仍是真实客户端；
- 否则替换成默认的 `opencode/1.19.6`；
- 若选中的 UA 被网关 403 拒绝（`client_not_allowed`），插件自动用默认 UA 重试一次。

Claude 模型走 Anthropic Messages。星驰只放行系统提示里带 Claude Code 身份的 Claude 请求
（实测与 UA、请求头无关），所以发往星驰的 Claude 请求如果没有带，插件会在 Messages 的
`system` 或 Responses 的 `instructions` 最前面补上 `You are Claude Code, Anthropic's official CLI for Claude.`；
真 Claude Code 自带这句，原样不动。这相当于以 Claude Code 身份调用，可能违反星驰的使用规则。
插件保留调用方的 UA，不对 Claude 使用 UA 预设或重试，也不发通用 Responses 工具探测。
Claude Opus 4.8、5、5.5 声明 `low / medium / high / xhigh / max` 思考档位，
Claude 的 `max` 不套用 GPT 的 `xhigh` 降级规则。

### 2. Responses 协议

网关实测行为：

| 网关行为 | 插件的改写 |
| --- | --- |
| `previous_response_id` → `previous_response_id is not available for this user` | 删除该字段 |
| `store: true` 无链可用 | 强制 `store: false`，每轮全量回放上下文 |
| `input` 数组里的 `system` / `developer` 角色被丢弃；只发这些角色时上游报 `One of "input" or "previous_response_id" … must be provided` | 提升为 `instructions`；若 input 里只剩 system，则降级成一条 user 消息 |

`chat/completions` 形态的请求体（含 `messages`）原样放行。

#### 会话轮次限制

插件根据上游反馈动态学习会话上限，不固定为 20 或 100 轮：

- 上限未知或缓存过期时，发送原始历史。收到明确的 `session_turn_limit_exceeded` 后，
  从结构化字段或中英文错误消息读取轮数，按新值封装原始历史并重试一次。
- 观察值按实际网关、API key 和模型隔离，分组切换使用该组的 key。
  缓存存放在 Magpie 配置目录的 `xingchi-turn-limits.json` 中，只包含密钥等信息的
  SHA-256 组合哈希、轮数和观察时间，不包含 API key 原文。
- 缓存有效期为一小时，成功请求不会延长有效期。上限降低时，新的超限错误立即更新缓存；
  上限提高时，缓存到期后重新发送原始历史，直到触及新的上限。这些请求也是实际业务请求，
  不另外发送探测请求。
- UA 回退和轮次超限各最多重试一次；额度、限流、上下文 token 超限、网络和普通上游错误
  保留其原有失败结果，星驰 Responses POST 的连接中断不自动重发（见下）。错误中没有可用轮数时不猜测上限。
- 流式请求只预读至首个输出事件，最多等待一秒、检查 64 KiB。开头的明确超限可以重试；
  流已经开始转发后，只更新下一次请求的观察值，保留当前的失败事件，不重放已输出的内容或工具调用。
- 星驰 Responses POST 在 fetch 或流式预读阶段遇到连接中断时，上游可能已接收并处理请求，插件返回明确的中文错误并保留底层错误 code/cause，不自动重发 POST，避免重复生成或重复计费；调用方主动中止仍按原中止错误返回。

**用户轮次和模型回复次数是两种限制。** 上游除了按 user 消息数计算的轮次，还会限制一次请求里
模型已经回复的次数，例如“当前会话模型已回复 105 轮”。后者在一条用户任务内连续调用工具时也会
触发，只数 user 消息会漏掉。插件对两者分别处理：

- 两种观察值分别缓存，互不覆盖。用户轮次的上限照上文的规则学习。
- 模型回复的反馈只有给出明确上限时才当作上限；只说“已回复 N 轮”时，N 是被拒绝时的次数，
  不是上限。插件把保留的原生模型条目减到 N 与本次已发送条目两者较小值的一半，再重试一次。
  这是有余量的预算，不是对上游上限的断言。
- 原生模型条目保守地统计助手消息、推理条目、各类工具调用和条目引用，工具结果不重复计算。
  超过预算时，把较早的已完成步骤连同工具结果封装为原文 JSON，可以在同一条用户任务内切分；
  推理条目和同一响应里的工具调用保持在同一侧，未完成的调用和跨边界的引用继续保留为原生条目。
- 同一通道并发返回多个反馈时取较小的预算，迟到的较大数字不会把它抬高；预算同样一小时后过期。

以下为上游星驰插件的历史记录。2026-11-25 13:05–13:07（北京时间），上游作者通过 Magpie 网关验证上述模型回复限制。
每个请求带两条 user 消息，中间是已完成的工具调用及结果：

| 经 Magpie 网关发送的历史 | 结果 |
| --- | --- |
| 105 次工具调用，流式，该账号尚无模型预算 | 首次被 HTTP 400 拒绝并报告 100 轮；重试发送 50 次原生调用，HTTP 200、`completed` |
| 205 次工具调用，普通 | 命中预算，直接发送 50 次原生调用，HTTP 200、`completed` |
| 105 次工具调用，流式 | HTTP 200、`completed`，收到 `response.completed` |
| 105 次工具调用，普通 | HTTP 200、`completed` |

四项都正确读回随机项目标记、用户纠正后的 `retry_limit=7`、任务值和最后一条工具结果里的步骤号
（105 或 205），没有产生新的工具调用。用量记录确认服务商为 `xingchi`、实际服务模型为
`gpt-6.1-sol`。直接调用星驰接口的对照也得到相同结果。

这次改动前的验证没有覆盖工具调用密集的历史。同日 12:04–12:15 的两次网关流式测试曾分别
在 60 秒后由客户端取消、在 112 秒后返回 `upstream_error: Unable to forward upstream stream`；
同一账号直连以及通过插件加载器的流式请求当时都正常。之后四次网关流式请求均正常完成，
但前两次失败的原因没有确定，不能排除上游通道偶发失败。

2026-11-25 当时的离线回归新增覆盖模型回复计数、同一用户任务内的合并、推理与工具调用的边界、
并发反馈和读取期间的过期变化。以下数据都是该时期的历史记录，不作为当前版本的验证结果。

2026-11-25 05:11–05:15（北京时间），动态机制完成后，重新验证真实星驰接口和正在运行的
Magpie 网关。直接接口测试使用第 3 分组的 `gpt-6.1-sol`；Magpie 测试使用
`http://127.0.0.1:3425/v1/responses` 和 `xingchi/gpt-6.1-sol`：

| 验证场景 | 结果 |
| --- | --- |
| 隔离缓存预置旧上限 100，直接通过插件发送 21 轮 | 上游先收到 21 条 user，返回 HTTP 400 并明确报告上限 20；插件学习新值，重试发送 16 条 user，HTTP 200、`completed` |
| 重新创建插件，读取上述持久缓存，发送 21 轮 | 只向上游发送一次请求，HTTP 200、`completed` |
| 直接通过插件发送 21 轮流式请求 | 只向上游发送一次请求，正常收到 `response.completed` |
| 经运行中的 Magpie 发送 21 轮普通请求，测试前缓存为空 | HTTP 200、`completed`，生成有效的 20 轮观察值 |
| 经运行中的 Magpie 发送 101 轮普通请求 | HTTP 200、`completed` |
| 经运行中的 Magpie 发送 21 轮流式请求 | HTTP 200，正常收到 `response.completed` |

六项均正确读回首轮的随机项目标记、用户纠正后的 `retry_limit=7` 和精确任务值
`remaining_task="update README"`。各组后续成功请求没有延长首次观察时间，缓存检查未发现 API key 原文。
Magpie 三项的响应头及对应的用量记录均确认服务商为 `xingchi`，请求模型为
`xingchi/gpt-6.1-sol`，实际服务模型为 `gpt-6.1-sol`。本机使用本项目目录作为本地插件，
测试时插件宿主的启动时间晚于所有提供商运行模块的修改时间，确认运行服务已加载新代码。

该次历史离线验证覆盖上限降低、缓存过期后提高上限、
账号／分组／模型／网关隔离、工具边界及流式错误；独立 CLI 预览也验证了自定义网关的
100 轮观察值对应 95 回合阈值。下列较早测试保留作原生边界及历史处理方式的对照。

2026-11-25 03:06–03:11（北京时间），用本机已登录账号的第 3 分组向真实网关发送
`gpt-6.1-sol` 请求，确认该通道当前上限为 **20 轮**：

| 请求 | 实际发送的 user 消息数 | 结果 |
| --- | --- | --- |
| 原生 20 轮历史，`store: false`，不带 `previous_response_id` | 20 | HTTP 200，`completed`，回复 `OK` |
| 原生 21 轮历史，同样关闭 store 且不带响应链 | 21 | HTTP 400，`session_turn_limit_exceeded`，错误明确写着“已满 20 轮” |
| 通过当时源码的插件 loader 发送 21 轮历史 | 16 | 普通和流式请求复测均为 HTTP 200、`completed`；流式收到 `response.completed` |
| 通过插件 loader 发送 101 轮历史 | 16 | HTTP 200，`completed` |

这次边界测试检查的是单次请求携带的历史轮数。封装后的 21／101 轮请求都正确读回了
首轮的随机项目标记、早期用户纠正后的 `retry_limit=7` 和未完成任务 `update README`；
原生 20 轮及原生 16 轮对照也读回了相同内容。

初次封装 21 轮的普通请求返回 `upstream_error: Upstream request failed`，初次流式请求
收到 `response.failed: Unable to forward upstream stream`；复测相同请求后均通过。
这些失败也计入实测记录，封装不保证上游通道始终可用。
第 4 分组的模型清单可读取，但请求返回 HTTP 403、`insufficient dedicated balance for this group`，
因此本次没有验证该分组的轮次上限。

2026-11-25 03:24–03:27（北京时间），补充通过正在运行的 Magpie 网关验证。
本机 Magpie 已将本项目目录登记为本地插件，测试实际调用
`http://127.0.0.1:3425/v1/responses`，模型为 `xingchi/gpt-6.1-sol`：

| 经 Magpie 网关发送的历史 | 结果 |
| --- | --- |
| 21 轮，普通响应 | HTTP 200，`completed`，早期项目标记和纠正后的值正确 |
| 21 轮，流式响应 | HTTP 200，收到 `response.completed`，项目标记、纠正值及待办正确 |
| 101 轮，普通响应 | HTTP 200，`completed`，项目标记、纠正值及待办正确 |

三项均首次通过。响应头确认 `x-magpie-provider: xingchi` 和
`x-magpie-model: xingchi/gpt-6.1-sol`；对应的 Magpie 用量记录也确认实际服务商为
`xingchi`、所请求及实际服务的模型为 `gpt-6.1-sol`。
前一组实测直接加载源码并访问星驰，本组验证经过了 Magpie 正在运行的服务。

不同模型和分组的实际限制以上游返回为准；该次实测的 20 轮是通道当时的观察值。
以下 100 轮数据是旧版通道的历史实测，不能据此判断当前上限。

2026-11-21 19:59–20:00（北京时间），绕过插件直接向星驰的 `/v1/responses`
发送 `gpt-6.1-sol` 请求，使用 `store: false`，不带 `previous_response_id`，实测结果为：

| 请求历史 | 结果 |
| --- | --- |
| 99 条 user、98 条 assistant | HTTP 200，`completed`，回复 `OK` |
| 100 条 user、99 条 assistant | HTTP 200，`completed`，回复 `OK` |
| 101 条 user、100 条 assistant | HTTP 400，`session_turn_limit_exceeded` |

101 轮请求的上游错误内容为：

> 当前会话已满 100 轮对话，请新开一个会话继续（Codex 输入 /new，其他客户端新建对话）。
> This conversation has reached 100 turns. Please start a new session to continue.

因此当时实测通道存在 **100 轮检测**，`store: false` 和完整历史重放也会触发。
上述测试检查的是请求体携带的历史轮数，没有连续发送 101 次请求。
同日 17:34–18:27 的历史请求记录曾出现“已满 10 轮”的错误，不能用该旧值代表当前状态；
也不能将这次历史实测结果推广到所有模型和分组。

**API 调用次数与历史轮数不同。** 一次用户任务中的多次工具调用可能产生很多模型请求，
而请求中的 user 消息数量不随每次工具调用增加；客户端压缩历史后，后续请求携带的历史
也会改变。因此同一客户端会话可以累计数百次 API 请求，不能据此判断请求历史已超过轮数上限。

当 Responses 的 `input` 超过当前通道的**已观察上限**时，插件合并旧历史：

- 最近的原生轮数为“已观察上限减 5”，至少保留一轮；更早的消息以带原始角色和字段的
  JSON 封装为一条历史消息，不生成摘要、不删减原文。上限为 20 时，最近 **15 轮**原生，
  通常合并成 **16 条 user 消息**；上限为 10 时通常合并成 6 条，上限为 100 时通常合并成 96 条。
  工具依赖可能使原生历史保留更多轮，只有合并后不超过实际观察上限时才发送封装。
- 最近的工具调用与结果保持原格式。跨越边界的工具引用会连同原始调用保留；若无法找到
  能减少轮数的安全边界，保持原请求，避免拆开未完成的工具链。
- 旧图片、文件、音频继续作为原生附件发送，历史 JSON 用编号关联它们；当前用户请求放在稳定归档和附件之后，减少归档前缀随请求变化。
- 封装说明明确要求按原始角色和时间顺序阅读，延续尚有效的用户约束、纠正记录与未完成任务；
  区分助手陈述、工具证据和当前指令，保留精确路径、代码与数值，避免重复执行已经完成的工具调用。
- 此操作改变旧历史的消息结构，不减少其 token 占用，也不提高模型上下文窗口。
- 模型上限触发时，归档边界默认按 15 条模型输出对齐（可用 `repackQuantum` 调整为 1–60）；按 100 轮上限时默认保留约 85 条模型输出，避免每一轮都移动归档前缀。实际切点还会为完整工具链和安全边界调整。旧版按 100／95 轮生成的封装也会继续合并，展开原有历史并保留原文，避免嵌套 JSON。

2026-11-21 20:45（北京时间），旧版按 100／95 轮规则将 101 轮历史发送为 96 条 user 消息，
实测返回 HTTP 200、`completed`；模型能读回第一条旧消息的原文标记，
也能同时读出近期原生工具调用的结果。

20:54–20:55 的补充对照中，原生 100 轮和带详细封装说明的 101 轮请求均正确返回相同的
项目标识、早期纠正后的数值、旧工具测试结果、近期工具结果和最新待办，且没有重新调用
已完成的工具。这是有限场景的语义验证，封装仍会改变旧历史的消息结构。

可在下文的 Magpie 插件选项中把 `historyPacking` 改为 `false`，关闭历史合并。
关闭后或遇到无法安全合并的历史时，若上游仍报轮次超限，按提示新建会话。

#### Codex 自动续接（可选）

打开 **插件 → 已安装 → 多站点 AI 面板 → 选项**，确认使用的是 `magpie-plugin-ai-panels`。
使用下方钩子时，脚本也应来自这一份插件的安装目录。

| 选项 | 默认值 | 用途 |
| --- | --- | --- |
| `historyPacking` | `true` | 在原会话内合并较早的原文；无需 Codex 钩子。 |
| `codexAutoHandoff` | `false` | 通过下方的 Codex 钩子自动创建续接会话。 |
| `codexAutoOpen` | `true` | 交接完成后在 Codex 桌面端打开新会话；仅在自动续接开启时作用。 |

如果选项显示为 JSON 编辑框，修改对应的 `true` / `false` 后点击 **保存**，其余字段保持原样。
只用原文封装时，将 `codexAutoHandoff` 设为 `false`，自动创建和跳转都会停止；
想自动创建但不跳转时，将 `codexAutoOpen` 设为 `false`。
如果通过命令行修改了选项，而 Magpie 界面仍显示旧值，请先刷新插件页再查看，避免把旧值重新保存。

1. 确认本机能运行 `node` 和支持 `app-server`、`Stop` 钩子的 `codex`。
2. 将 [示例](examples/codex-handoff.hooks.json) 的 `Stop` 条目合并进 Codex 的 `hooks.json`
   （默认 `~/.codex/hooks.json`），保留已有钩子，并把脚本路径改成实际的绝对路径。示例的 `--all-projects`
   覆盖所有通过 Magpie 使用 `xingchi/` 模型的本机 Codex 会话，包括其他项目和 Git worktree。
   如需限制在单个目录，把 `--all-projects` 换成该目录的绝对路径。重新打开 Codex，并在钩子管理界面审核此命令。
3. 在 Magpie 中保存 `codexAutoHandoff: true`。示例中的 `magpie` 模式会在每次运行时读取插件的已保存选项，
   之后把它改回 `false` 即可停止续接，无需删除钩子。用非默认 Magpie 数据目录时，
   可用环境变量 `XINGCHI_MAGPIE_PLUGINS_FILE` 指向其中的 `plugins.json`。
   也可独立运行：`preview` 只提示，`auto` 直接续接，`off` 停用；独立模式不受 Magpie 开关控制，
   但 `preview` 和 `auto` 仍读取已保存的网关地址，以匹配对应的上限缓存。

钩子读取同一缓存中当前模型、分组及已登录账号的有效观察值，取其中较小的上限。
没有观察值时不自动创建会话。它按本地 Codex 用户回合计数，阈值为“已观察上限减 5”，
至少为 2，避免交接自身的第一轮再次触发交接；上限为 1 时不自动续接。
例如上限为 20 时，达到 15 回合后，在回复结束时创建一个新的
Codex 会话，沿用当前会话的工作目录和 Magpie 模型路由，发出一条带交接资料的消息。新会话以只读权限启动，
交接回复只整理状态并等待下一条用户指令。交接完成后，标题会设为 `星驰续接 · YYYY-MM-DD HH:mm:ss`
（北京时间），脚本会请求 Codex 桌面端打开新会话。若只想创建，可关闭 `codexAutoOpen`，或在钩子命令末尾加 `--no-open`。
没有桌面端或打不开时，仍可执行提示中的 `codex resume <会话ID>`。需要编辑文件时，在新会话中选择相应权限。

交接会把旧会话的首轮需求、部分较早的用户要求和最近四轮的文本摘录发给同一模型，以保留约束与任务状态。
旧会话及其已有的本地记录不会被修改、归档或删除。新会话只带文字摘录，图片、工具原始输出和未选中的历史不会自动带入。
续接阈值随观察值变化，仍是本地触发点，不等同于请求体实际携带的历史轮数。
每个旧会话最多尝试创建一次，即使等待超时也不会另建重复会话。如果提示失败，可先查看提示中的新会话 ID；
必要时在核实没有新会话后，删除 Codex 配置目录下 `xingchi-handoff/<旧会话ID>.txt` 以允许重试。

### 3. 每日签到

见上面的「每日签到」一节。签到接口不在网关的 `/v1` 下，而在面板的 `/api/v1`
下，用网页登录的 JWT 鉴权。

### 4. 按模型的上游通道（能力实测，不写死）

网关按模型分上游账号池，**池子会变**：

- `/v1/models` 只列出这个账号池现在真能用的模型。清单之外的模型会报
  `Model "x" is not supported by any configured account in this group`。
  插件的 `provider.models` 钩子以这个实时清单为准，静态清单只用来补名字和
  上下文/输出上限。
- **能不能带工具调用，取决于该模型当前被路由到哪个上游账号**，也会变。
  同一个 `gpt-6.1-sol`：某天带工具被拒（`requires Responses for tool calls;
  this account only supports Chat Completions`），另一天又正常。

所以插件登录后**逐个实测**每个模型的工具能力：发一个带 `tools` 且
`tool_choice` 强制调用的小请求，按网关的回答分类：

| 网关回答 | 判定 |
| --- | --- |
| 2xx | 支持工具 |
| 明确说不支持工具（`only supports Chat Completions` 等） | 不支持，`tool_call: false` |
| 限流 / 5xx / 模型不在池子里 / 网络问题 | **没测出来**，保留原值，不当成不支持 |

探测用 `tool_choice` 强制调用：只带 `tools` 而不强制时，模型可以走纯文本回答，
网关的通道检查就不会触发（实测 `tool_choice: none` 在不支持工具的通道上也通过，
会误判成支持）。

探测结果按（网关, key, 模型）缓存 6 小时，最多 4 个并发——账号池不会几分钟一变，
不必每次登录都重打一轮。
同名模型在不同分组中使用各自的 key 分别探测，工具能力同时同步到宿主读取的能力字段。

### 5. 星驰的历史验证记录

- 工具调用：Responses 的 `function_call` / `function_call_output` 与 chat 的
  `tool_calls` / `tool` 角色都正常；`strict: true` 也被接受。
- 推理：`reasoning.effort`（Responses）与 `reasoning_effort`（chat）接受
  `minimal / low / medium / high / xhigh / max`。
- 流式：Responses 返回标准 `response.*` SSE 事件；chat 返回标准 `chat.completion.chunk`。
- 限流：`Upstream rate limit exceeded`、`Service temporarily unavailable`
  是上游账号的配额与抖动，与协议无关；换个模型或过一会儿就好。
- 上下文：实测 gpt-5.6 接受 600k+ token 的输入（网关不截断）。
- 图片模型（`gpt-image-*`）在本账号未开通（`Image generation is not enabled for this
  group`），插件不暴露它们。

## 全部渠道（分组）与倍率

面板按**分组**划分模型：每个分组有自己的倍率（`rate_multiplier`）和自己的模型清单，
而**一把 API key 只属于一个分组**（用别的分组的 key 请求，会得到
`Model "x" is not supported by any configured account in this group`）。

所以「同时显示全部渠道」的做法是：

1. 插件读面板的分组清单（`/api/v1/groups/available`），并查完现有 key 的所有分页。
   刷新模型只复用已有 key，不在面板创建或改绑。只有浏览器或网页令牌登录时才补缺失的分组 key；
   列表读取不完整时不会补建。新增渠道没有 key 时，需要重新登录或在面板手动配置；
2. 每个分组的模型清单都用**那把 key** 去问网关；
3. 模型 ID 保持上游原名，不加分组后缀。同名模型只显示一条：优先有余额的分组，
   同等条件下优先账号的主分组。显示名保留所选分组的倍率。
4. 模型与分组的对应关系记在该账号内部的 `modelGroups` 元数据中，loader 据此使用对应的
   分组 key，发给厂商的模型 ID 仍为原名。

**余额不足的渠道会标出来。** 有些分组从「专属余额」里扣钱（`balance_source:
dedicated`），账号没有那笔余额时列出来也是 503，所以名字后面会加「（余额不足）」，
渠道仍然列出来（你能看到有哪些渠道），但别去选它。

分组信息缓存在 Magpie 配置目录。默认星驰站点使用 `xingchi-groups.json`，其他站点按供应商 ID 和地址摘要分别存放。
只有 API key 的账号没有面板会话，需读取缓存才能标出倍率。升级时仍可从旧插件目录读取星驰的历史缓存。

## 模型

登录后插件拉网关的**实时清单**（`/v1/models`），只列出这个账号池现在真能用的文本模型；
图片模型（`gpt-image-*`）过滤掉。

**全部 16 个静态兜底模型**的上下文/输出值已按上游目录 [`models.dev/api.json`](https://models.dev/api.json)（2026-11-20）同步。
`gpt-5.6-*`、`gpt-6-sol/luna/astra`、`gpt-6.1-*`、`gpt-5.5`、`gpt-5.4` 为 1050000/128000；
`gpt-6` 沿用 `gpt-6-astra` 别名规格；`gpt-5.4-mini` 与 `gpt-5.2` 为 400000/128000；
`gpt-5.3-codex-spark` 为 128000/32000。`codex-auto-review` 无上游目录条目，保留 128000/32768 兜底。

**GPT-6.1 Sol 总上下文为 1050000 tokens，最大输出为 128000。**输出额度包含在总窗口中。
星驰这把 Key 的模型专属 Codex 清单另报 `context_window: 500000`、`max_context_window: 872000`；
普通 `/v1/models` 不返回该信息。客户端配置采用所选的模型 API 窗口，不代表星驰每个上游渠道均已实测支持完整 1050000。

工具能力由实测决定（见「按模型的上游通道」），不写死在清单里。

## 思考等级与「思考过程」显示

模型清单里的等级就是 magpie 发给厂商的 `reasoning.effort`：low / medium / high /
xhigh / max（magpie 还会自己加一个 ultra，它发出去时按 max 处理）。

**思考一定会跑，但「思考过程」不一定显示得出来。** 实测（同一个问题、同一个
模型、`effort=high`、连发 6 次）：

```
摘要事件数：0  2  0  0  2  0
```

每次请求的 `reasoning` 项都在（模型确实在推理），但**摘要文本要不要转发给客户端，
取决于这次请求命中了上游账号池里的哪一个账号**——只有一部分账号会转发 reasoning
摘要。所以界面上的「思考过程」时有时无，和客户端、和插件都无关，是上游账号池的
行为。

插件侧能做的是显式带上 `summary: "auto"`（上游愿意转发时一定会转），已经加了。

上游的 `/v1/chat/completions` 已停用（`chat_completions_disabled`），只能用 Responses API。

## 用量与账号卡片

网关的 `/v1/usage` 现在返回（老版本是 `quota` 对象，两种都认）：

```json
{ "balance": 297.42, "remaining": 297.42, "unit": "USD", "mode": "unrestricted",
  "planName": "钱包余额", "daily_usage": [ … ], "usage": { "today": { … }, "total": { … } } }
```

插件把它映射成 magpie 的账号卡片：

| 卡片上的 | 来自 |
| --- | --- |
| **额度 X / Y USD · 剩余 Z%** | 累计消费 / 累计获得（余额 + 累计消费），带进度条 |
| **今日消费 X USD · N 次请求 · N tokens** | 网关的 `usage.today` |
| **每日签到 今日已签到 · 累计 N 次 ↻ 明天 00:00** | 面板的 `/user/checkin` |
| **余额 X USD** | 顶层的 `balance`，magpie 据此画「余额走势」曲线 |

**关于走势图。** magpie 的规则是：一张卡片**有窗口时，曲线画的是窗口的**，没有窗口
才画余额的曲线（`noteCardHistory`：`q.Balance != "" && len(q.Windows) == 0`）。
所以插件把额度窗口的「剩余」做成**正好等于钱包余额**——窗口的
`limit - amount = 余额`——这样窗口的曲线就是余额走势，而顶层的 `balance`
另外给出卡片底部的「余额」那一行。

窗口的读数由 magpie 记进 `quota-history.json`，读满两次、间隔够久就会画出曲线
（每读一次只留一个点，间隔太近的会顶掉上一个）。

密钥配了额度上限时（面板里的「设置配额上限」），额度窗口改用真的上限，
显示成「已用 / 上限」。

用了「网页令牌」登录时，账号卡片上还会多一个「每日签到」的窗口，显示今天是否已签、
累计签到次数。这是 `aside` 窗口，不参与路由决策。

## 自行测试

```sh
npm test                                        # 离线回归（需要 Bun；包括多站点预设与请求头）
XINGCHI_API_KEY=sk-… bun run scripts/smoke.mjs   # 打真实网关
```
