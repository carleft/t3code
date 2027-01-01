# t3-custom

> 非官方个人定制分支（基于 [pingdotgg/t3code](https://github.com/pingdotgg/t3code)，与 T3 Tools, Inc. 无关），详见仓库根目录 [`README.md`](../README.md)。

在个人 `t3-custom` 分支上自动跟随官方 T3 Code 正式版，并保留以下定制能力。GitHub Actions 负责自动合并与验证，只在全绿时打 `custom/vX.Y.Z-N` 标签；本机 `t3-custom` 直接拉取这些已验证标签完成 macOS arm64 构建、固定签名、预检和切换。

## 一键安装

```bash
curl -fsSL https://raw.githubusercontent.com/carleft/t3code/t3-custom/custom/install.sh | sh
```

装好后无需在本机保留源码仓库，也不用手动 `git pull`。直接在 macOS 系统终端运行 `t3-custom update` 即可升级到最新定制版。

如果本机已有源码仓库，也可以直接执行：`./custom/t3-custom install`。

> 说明：`install.sh` 从 `t3-custom` 分支获取最新脚本；`t3-custom update` 和 `self-update` 则始终只使用已通过 CI 验证的 `custom/v*` 标签。

## 定制特性

- **本地 Codex 代理额度展示（magpie）**：只展示本地代理的额度信息，不影响原有请求路由（仅作用于本机重编的 Server + Web；未打补丁的官方移动端仍可能按普通额度处理展示窗口）。
- **额度恢复后自动清除 `probeFailed`**：收到实时用量窗口后自动清除失败标记，避免状态一直卡在异常。
- **Loopback 配对模式（`t3 pair --loopback`）**：只输出本机回环配对链接（`127.0.0.1` 或 `::1`），不受 LAN 或 T3 Connect 开关影响；未指定 `--label` 时默认显示为 `loopback`。
- **内置 T3 Connect 公共配置**：构建时从 `.env.example` 白名单提取 4 个生产公共配置项（`T3CODE_CLERK_PUBLISHABLE_KEY`、`T3CODE_CLERK_JWT_TEMPLATE`、`T3CODE_CLERK_CLI_OAUTH_CLIENT_ID`、`T3CODE_RELAY_URL`）。
- **固定 Apple Development 签名**：用固定身份重签 `t3`（identifier `dev.local.t3-custom`），重建升级后 macOS 辅助功能（TCC）授权继续有效。默认使用 `security find-identity -v -p codesigning` 中唯一的 `Apple Development:` 证书，也可用环境变量 `T3_CUSTOM_CODESIGN_IDENTITY` 或 `~/.local/share/t3-custom/codesign-identity` 指定。
- **自动跟随官方正式版**：每 2 小时检查一次上游新正式版，自动合并、跑检查测试并打标签；遇到冲突绝不推送或打假标签，只发 Issue 通知你。
- **节日主题皮肤（New Year · Night Train / Dusk）**：从 [krl-gr/upcomputer](https://github.com/krl-gr/upcomputer) 仓库的 `newYearTheme` 移植而来（MIT，固定源提交 `654b614ba576930413c4f5c1fb67689e1e9fce93`），在 **设置 → 外观 → 界面 → New Year theme** 开启/关闭，不改动常规主题；未包含 Up.computer 品牌与其它功能，许可与署名见 [`apps/web/src/newYearTheme/SOURCES.md`](../apps/web/src/newYearTheme/SOURCES.md)。

## 所有命令速查

`t3-custom` 一共有 9 个命令。随时运行 `t3-custom -h` 或 `t3-custom <命令> -h` 也能看帮助。

| 命令                             | 大白话说明                                                                                                                                                             | 什么时候用                                                  | 在哪跑             |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------ |
| `t3-custom status`               | 看当前跑的什么版本、有没有可回滚的旧版、本地缓存了哪些包、GitHub 和官方有没有新版                                                                                      | 平时想看一眼状态、升级前后确认                              | 哪都能跑           |
| `t3-custom update [版本\|标签]`  | 拿最新（或指定）的已验证版本，本地构建、签名、预检，然后把 CLI 和后台服务切过去                                                                                        | 日常升级（**最常用**）                                      | **macOS 系统终端** |
| `t3-custom prepare [版本\|标签]` | 只做下载、构建、签名、预检，**不切换**正在运行的服务                                                                                                                   | 想提前把包准备好，或者只测试能不能编过                      | 哪都能跑           |
| `t3-custom gc [--dry-run]`       | 清理 `~/.local/share/t3-custom/builds/` 里的旧安装包缓存；会自动保留「当前版本 + 可回滚版本 + 最近 2 个定制版」以及它们对应的官方底座                                  | 觉得硬盘占多了；先加 `--dry-run` 预览，确认没问题再去掉真删 | 哪都能跑           |
| `t3-custom rollback`             | 一键切回上一次切换前保存的旧版本（会保留 T3 的数据库兼容性检查）                                                                                                       | 新版本用着不对劲，想立刻退回去                              | **macOS 系统终端** |
| `t3-custom official`             | 切回和当前定制版同基础版本号的**官方原版** CLI 和服务                                                                                                                  | 怀疑是定制改动惹的祸，想切回官方对照一下                    | **macOS 系统终端** |
| `t3-custom self-update`          | 从 Fork 仓库最新的 `custom/v*` 标签更新 `t3-custom` 脚本自己                                                                                                           | 以后如果改了 `t3-custom` 本身的逻辑，用它升级脚本           | 哪都能跑           |
| `t3-custom install`              | 把当前这个脚本安装到 `~/.local/bin/t3-custom`                                                                                                                          | 新 Mac 首次安装，或本地改完脚本重新装                       | 哪都能跑           |
| `t3-custom uninstall`            | 如果当前跑的是定制版就先切回同基础版本的**官方原版**（自带 `official` 功能），再删除 `~/.local/bin/t3-custom` 和 `~/.local/share/t3-custom`（不会动 `~/.t3/userdata`） | 不想再用定制版，想彻底卸载恢复官方                          | **macOS 系统终端** |

### 可选参数（`update` 和 `prepare` 通用）

- `[版本|标签]`：不写就默认用 Fork 最新的 `custom/v*` 标签；也可以指定正式版本号（如 `0.1.19`）或完整标签（如 `custom/v0.1.19-0`）。
- `--from <仓库路径>`：不拉 GitHub 标签，直接用你**本地仓库当前已提交的 HEAD** 来构建调试（会自动跑代码检查和定制测试）。
- `--verify`：即使 GitHub Actions 已经验证过，也在本机重新跑一遍代码检查和 `custom/tests.txt` 里的测试，并且跳过构建缓存强制重编。

### 常用示例

```bash
t3-custom status                         # 看一眼当前状态和有没有新版
t3-custom update                         # 日常一键升到最新定制版（在系统终端跑）
t3-custom update 0.1.19                  # 升到 0.1.19 对应的最新定制标签
t3-custom update custom/v0.1.19-0        # 精确切到某一个定制标签
t3-custom prepare                        # 只提前编好并预检，不打断当前服务
t3-custom prepare --from .               # 调试本地已提交的改动（不切换服务）
t3-custom prepare --verify               # 强制本机重新跑检查、测试并重编
t3-custom gc --dry-run                   # 先看看会删掉哪些旧构建
t3-custom gc                             # 真删旧构建，腾硬盘空间
t3-custom rollback                       # 新版有问题，退回上一版（在系统终端跑）
t3-custom official                       # 临时切回同基础版本的官方版（在系统终端跑）
t3-custom self-update                    # 更新 t3-custom 脚本自身
t3-custom uninstall                      # 切回官方版并彻底卸载 t3-custom（在系统终端跑）
```

> **为什么要强调「在 macOS 系统终端跑」？**  
> `update`、`rollback`、`official`、`uninstall` 会重启 T3 后台服务；如果在 T3 自己的终端里跑，服务重启时会把自己所在的会话一起停掉，脚本会主动拦住你。

> **本地缓存说明**：已经构建过且「提交 SHA + 脚本内容 + 签名身份」没变的版本，再次 `update`/`prepare` 会直接复用本地缓存（不重下、不重编），只做一次快速预检。

日常升级请用 `t3-custom update`，避免使用官方 `t3 update` 或界面内自动更新覆盖自定义版本。

## 自动化流程（GitHub Actions）

工作流位于 [`.github/workflows/sync-custom.yml`](../.github/workflows/sync-custom.yml)：

1. 每 2 小时（或手动 `workflow_dispatch` / 推送 `t3-custom` 时）查询 `pingdotgg/t3code` 最新正式版 Release，确认已上传 `t3-<version>-darwin-arm64.tar.gz` 和 `SHA256SUMS`。
2. 自动执行 `git merge refs/tags/vX.Y.Z`（提交消息带 `[skip ci]` 防止循环）。
3. 仅对定制改动运行 `effect-tsgo vp check`、`custom/tests.txt` + 新增/修改的测试文件，以及 `vp run --filter t3 build:bundle`。
4. 全绿后推送 `t3-custom` 并打 `custom/vX.Y.Z-N` 标签（自动关闭旧的 `custom-sync` 告警 Issue）。
5. 冲突或测试失败时**不会推送、不会打 tag**，而是幂等创建/更新一个带 `custom-sync` 标签的 GitHub Issue 通知你。

> **标签与版本映射**：Git Tag 使用 `custom/vX.Y.Z-N`（避免命中上游 `release.yml` 的 `v*.*.*` 规则），构建出的运行时版本号仍保持 `X.Y.Z+custom.N`（避免 T3 将定制版误判为低于官方版而被自动更新覆盖）。

## 冲突处理

收到 `custom-sync` Issue 通知时：

1. 在本地 `t3-custom` 分支拉取上游 tag：`git fetch upstream --tags`
2. 执行 `git merge vX.Y.Z`（不要 `--squash`、不要 `rebase`），解决冲突并跑通检查与测试。
3. 推送 `git push origin t3-custom`，GitHub Actions 会自动验证、打 `custom/vX.Y.Z-0` tag 并关闭 Issue。
