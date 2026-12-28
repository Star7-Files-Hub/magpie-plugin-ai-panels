# Magpie v0.1.6343 签到编辑页补丁

星驰原插件 `0.5.1` 的 [`auth.checkin(getAuth)`](https://github.com/2228293026/magpie-plugin-xingchi/blob/b0176fe3914d9df8797c4bcb3739a3379fcfb14b/index.mjs#L1810) 使用当前账号的网页会话，通过 `GET /api/v1/user/checkin` 查询状态。遇到 401 时，插件会尝试续期并保存会话。只有活动开启且当天未签时，插件才向同一路径发送 `POST` 领取奖励。原插件还会在领取成功或确认已签到后处理抽奖票和盲盒。

多站版从 0.6.10 起同步了原插件 `0.5.1` 的抽奖与盲盒功能。星驰预设在签到成功或确认当天已签后调用 `drainLottery` 处理积累的抽奖票和盲盒，并在刷新用量时通过 `tickLottery` 按需单步抽奖或开盒。其他站点预设不触发星驰抽奖。

多站版 0.6.18 的[十一个预设](../site-presets.mjs)中，星驰、OpenMinds、OmniAI、轻享 AI、雍和 AI、NineK、NBAPI、Elysia、HollowAPI 与方舟Ai（Arcabox）[注册了 `auth.checkin`](../index.mjs)（共十站支持原生签到）。Magpie [按账号安排签到](https://github.com/yetone/magpie/blob/v0.1.6343/internal/provider/plugin_checkin.go#L413)，并在[供应商编辑页](https://github.com/yetone/magpie/blob/v0.1.6343/internal/gui/assets/plugincheckins.js#L29)绘制开关、时间和「立即签到」。FreeGG 仅支持 API key 登录，应用此补丁后也不会出现签到开关。

在「供应商 → 编辑 → 高级 → 路由」中，「签到」位于「会话保持」和「备用」之间。该站需要有登录记录，且 Magpie 内置的「预热与签到」已启用。Magpie [只列出勾选「使用」的账号](https://github.com/yetone/magpie/blob/v0.1.6343/internal/provider/checkin.go#L359)。原版 `v0.1.6343` 在[同站至少有两个这样的账号](https://github.com/yetone/magpie/blob/v0.1.6343/internal/gui/assets/app.js#L22111)时显示账号独立开关。关闭「每日自动签到」会隐藏时间设置，保留账号选择。

此补丁适用于 Magpie `v0.1.6343` 主程序，需要应用到该版本源码并重新构建。单独更新插件不会安装补丁。三处修改都在 `internal/gui/assets/` 下。

- `app.js` 让插件供应商的单账号也显示「关闭 / 开启」。当卡片 ID 因重名带有 `-plugin` 后缀时，仍能匹配原供应商的设置。
- `advgroups.js` 复用原生编辑页布局。登录、改名或更改「使用」后刷新账号列表，忽略迟到的旧响应。
- `provlinks.js` 让设置搜索结果跳到对应供应商的总开关、全局时间或本站时间。

时间和参与账号仍由 Magpie 管理。开启「每日自动签到」后，在「此服务商的签到时间」选择「单独时间」，或选择「跟随所有服务商」使用全局设置。账号行下方的「立即签到」可以单独手动领取。

## 获取并应用源码补丁

在 `magpie-plugin-ai-panels` 仓库根目录用 PowerShell 执行以下命令。确认 `--check` 成功后再应用补丁。

```powershell
git clone --config core.autocrlf=false --branch v0.1.6343 --depth 1 https://github.com/yetone/magpie.git ..\magpie-6343
git -C ..\magpie-6343 apply --check "$PWD\compat\magpie-v0.1.6343-checkin.patch"
git -C ..\magpie-6343 apply "$PWD\compat\magpie-v0.1.6343-checkin.patch"
```

构建 Windows 版本时，在已安装 Go 1.26.8 和 GNU Make 的环境中打开 POSIX shell，进入 **Magpie 源码根目录** `../magpie-6343` 执行以下命令。

```sh
make VERSION=v0.1.6343 release-windows
```

Windows x64 的构建产物为 `dist/magpie-windows-amd64.exe`。如需使用，请先完全退出 Magpie，将原安装目录备份到另一位置，再把构建产物以 `magpie.exe` 的文件名放入原安装目录。更新或重装 Magpie 可能覆盖界面补丁。恢复安装时，完全退出 Magpie 并从备份还原原文件。

如需撤回源码修改，回到 `magpie-plugin-ai-panels` 仓库根目录，用 PowerShell 执行以下命令。首行只检查能否回退，第二行执行回退。

```powershell
git -C ..\magpie-6343 apply --reverse --check "$PWD\compat\magpie-v0.1.6343-checkin.patch"
git -C ..\magpie-6343 apply --reverse "$PWD\compat\magpie-v0.1.6343-checkin.patch"
```

## 离线验证

`verify-checkin.cjs` 使用隔离浏览器和模拟的 Magpie 页面接口验证补丁后的界面，不登录真实账号，也不请求任何模型网关。测试覆盖账号开关、单账号、本站时间、立即签到、设置搜索定位、账号改名以及停用账号后的迟到响应处理。

需要 Node.js 22 或更高版本、`playwright-core` 和 Chrome 或 Edge。先将 Magpie `v0.1.6343` 源码克隆到 `../magpie-6343` 并应用补丁，再从本仓库根目录运行以下命令。

```powershell
npm install --no-save --package-lock=false playwright-core@1.65.2
$env:MAGPIE_CHROMIUM_EXE = "C:\Program Files\Google\Chrome\Application\chrome.exe"
node compat/verify-checkin.cjs ..\magpie-6343
```

Chrome 不在该路径时，将 `MAGPIE_CHROMIUM_EXE` 改为本机 Chrome 或 Edge 可执行文件路径。脚本会在系统临时目录写入测试结果和截图。
