# t3-custom

> 非官方个人定制分支（基于 [pingdotgg/t3code](https://github.com/pingdotgg/t3code)，与 T3 Tools, Inc. 无关），详见仓库根目录 [`README.md`](../README.md)。

在个人 `t3-custom` 分支上自动跟随官方 T3 Code 正式版，并保留以下定制能力。GitHub Actions 负责自动合并与验证，只在全绿时打 `custom/vX.Y.Z-N` 标签；本机 `t3-custom` 直接拉取这些已验证标签完成 macOS arm64 构建、固定签名、预检和切换。

## 心智模型：官方 vs 自定义

每个组件只有两种状态：

| 组件        | **官方**                                                                                | **自定义**                                                                                                            |
| ----------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| **server**  | 上游发布的 CLI + 后台服务 + 捆绑的 `client/` Web UI（三者是一个原子单元，不要拆开理解） | 在本机构建并激活的 `X.Y.Z+custom.N`（或 `+magpie` / 本地 `+local`）                                                   |
| **desktop** | `/Applications/T3 Code (Beta).app` 内置前端                                             | `desktop-settings.json` 的 `customFrontend` 指向 `~/.local/share/t3-custom/desktop-frontend`（不重签、不重打 `.app`） |

`t3-custom` 只有 **6 个命令**：`status`、`setup`、`update`、`official`、`gc`、`uninstall`。

## 一键安装脚本（仅安装 CLI 本身）

```bash
curl -fsSL https://raw.githubusercontent.com/carleft/t3code/t3-custom/custom/install.sh | sh
```

`install.sh` 会拉取 Fork 上**最新已通过 CI 的 `custom/v*` 标签**里的 `custom/t3-custom`，校验语法后安装到 `~/.local/share/t3-custom/installed/t3-custom`，并 symlink 到 `~/.local/bin/t3-custom`。

安装完成后**不会**自动切换你的 T3 服务或桌面版。下一步在 **macOS 系统终端**运行：

```bash
t3-custom setup          # 或先 t3-custom status
```

如果本机保留了源码仓库，也可以直接运行 `./custom/t3-custom`（视为「本地脚本」，不会自动覆盖已安装副本）。

> `update`（非 `--build-only`）在从已安装路径运行时，会先自动把脚本更新到最新 `custom/v*` 标签再 re-exec，并写入 `~/.local/share/t3-custom/installed.tag`。

## 定制特性

- **本地 Codex 代理额度展示（magpie）**：只展示本地代理的额度信息，不影响原有请求路由（仅作用于本机重编的 Server + Web；未打补丁的官方移动端仍可能按普通额度处理展示窗口）。
- **额度恢复后自动清除 `probeFailed`**：收到实时用量窗口后自动清除失败标记，避免状态一直卡在异常。
- **Loopback 配对模式（`t3 pair --loopback`）**：只输出本机回环配对链接（`127.0.0.1` 或 `::1`），不受 LAN 或 T3 Connect 开关影响；未指定 `--label` 时默认显示为 `loopback`。
- **内置 T3 Connect 公共配置**：构建时从 `.env.example` 白名单提取 4 个生产公共配置项。
- **固定 Apple Development 签名**：用固定身份重签 `t3`（identifier `dev.local.t3-custom`），重建升级后 macOS 辅助功能（TCC）授权继续有效。
- **自动跟随官方正式版**：每 2 小时检查上游新正式版，自动合并、跑检查测试并打标签；冲突时绝不推送或打假标签。
- **节日主题皮肤（New Year）**：设置 → 外观 → 界面 → New Year theme。

## 命令说明

| 命令                                                                      | 作用                                                                                                                 |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `t3-custom status`                                                        | 查看 `script` / `server` / `desktop` 是 **官方** 还是 **自定义**，缓存构建、Fork 与上游版本                          |
| `t3-custom setup [server \| desktop] [--restart]`                         | 切换到**最新自定义**（已自定义且已是最新则幂等）                                                                     |
| `t3-custom update [--from <repo>] [--verify] [--build-only] [版本\|标签]` | 仅更新**当前已是自定义**的组件；不会把官方组件翻成自定义                                                             |
| `t3-custom official [server \| desktop] [--restart]`                      | 把指定组件切回**官方**                                                                                               |
| `t3-custom gc [--dry-run]`                                                | 清理旧构建与临时目录（保留当前 server + 最近 2 个 `+custom.*` 包及对应官方底座；**不**保留未激活的 `+local.*` 构建） |
| `t3-custom uninstall [--restart]`                                         | 恢复官方 server、关闭本工具管理的桌面前端，并删除安装目录                                                            |

### `setup`

- **无参数**：最新自定义 **server** + 启用 **desktop** `customFrontend` 并同步 `desktop-frontend`。若桌面版正在运行，必须加 `--restart`（会在改 server **之前**校验，避免半成品状态）。
- **`setup server`**：只切换 server；若 desktop 已是自定义，会自动同步 `desktop-frontend`（同步失败仅警告）。`--restart` 不适用于此子命令。
- **`setup desktop [--restart]`**：只启用桌面自定义前端并**强制**从当前 server 的 `client/` 同步；server 未安装会提示先 `setup server`；server 仍为官方时也会启用桌面，但会提示可再跑 `setup server`；若 `customFrontend` 指向其他目录会拒绝。

### `update`

- **`--build-only`**：等同旧版「只构建进缓存」，不要求系统终端，**不**切换 server/desktop（server 为官方时也允许）。
- **默认**：若 server 是自定义 → 构建/复用缓存、验证、激活；若 server 是官方或未安装 → **跳过 server** 并提示运行 `setup server`（若带了 `--from` / `--verify` / 显式版本且未加 `--build-only` 会直接失败并提示）。
- **server 已是官方版**时，必须加上 `--build-only` 才能仅构建进缓存；否则不会构建也不会把官方 server 改成自定义。
- desktop 已是自定义时，会把 `desktop-frontend` 与当前 server 版本对齐；desktop 为官方则跳过。不能与 `--from` 同时指定 `[版本|标签]`。

可选参数：

- `[版本|标签]`：Fork 最新 `custom/v*`、正式版号（如 `0.1.19`）或完整标签（如 `custom/v0.1.19-0`）；仅当 server **已是自定义**时才会切换激活（否则请用 `setup server`）。
- `--from <仓库路径>`：用本地仓库**已提交**的 HEAD 构建（版本后缀为 `+local.N`，与发布用 `+custom.N` 区分）；不可与 `[版本|标签]` 同用。
- `--verify`：跳过缓存，本机重跑 `vp check` 与 `custom/tests.txt`。

### `official`

- **无参数**：若 desktop 指向本工具目录则先关闭 `customFrontend`（指向**其他**目录时会拒绝），再把 server 切回**同基础版本号**的官方包。
- **`official server`**：只切 server；desktop 若仍是自定义，会用官方 `client/` 同步到 `desktop-frontend` 以对齐版本（同步失败仅警告）。`--restart` 不适用于此子命令。
- **`official desktop [--restart]`**：只恢复内置前端，不要求系统终端；若已是官方内置前端则直接返回。

### 桌面版自定义前端

桌面版默认读 `.app` 内置 `client/`。启用自定义后，配置写入 `~/.t3/userdata/desktop-settings.json` 的 `customFrontend.directory`（固定为 `~/.local/share/t3-custom/desktop-frontend`）。

```bash
t3-custom setup desktop --restart   # 首次或修复桌面前端
t3-custom official desktop --restart  # 恢复内置前端
```

桌面版**运行中**修改配置会被内存状态覆盖，因此 `setup` / `official` / `uninstall` 在需要改 desktop 配置时，若进程仍在运行须加 `--restart`（脚本会先退出桌面版、**重新读取**配置文件再写入，避免覆盖窗口位置等字段）。

`update` / `setup` / `official server` 在 desktop 已指向本工具目录时，会自动同步 `desktop-frontend`；同步失败只会警告，不会回滚已成功的 server 切换。

日常升级请用 `t3-custom update`（server 已是自定义时），避免官方 `t3 update` 或界面内自动更新把定制 server 盖掉。

### 常用示例

```bash
t3-custom status
t3-custom setup                              # 系统终端：自定义 server + desktop
t3-custom setup server                       # 只切 server
t3-custom setup desktop --restart            # 只启用/修复桌面前端
t3-custom update                             # 升级已是自定义的 server（及桌面目录）
t3-custom update --build-only                # 只构建进缓存，不切换
t3-custom update --from . --build-only       # 本地仓库调试构建
t3-custom official                           # 系统终端：官方 server + 关闭本工具桌面前端
t3-custom official desktop --restart
t3-custom gc --dry-run
t3-custom uninstall --restart                # 系统终端
```

> **为什么在系统终端跑？**  
> `setup`（含 server）、`update`（非 `--build-only`）、`official`（含 server）、`uninstall` 会重启 T3 后台服务；在 T3 内置终端里跑可能被服务重启打断。

> **构建缓存**：同一提交 SHA + 签名身份 + 构建配方版本（`BUILD_RECIPE_VERSION`）未变时复用 `~/.local/share/t3-custom/builds/`；修改 `t3-custom` 脚本帮助文字不会强制重编。

## 自动化流程（GitHub Actions）

工作流位于 [`.github/workflows/sync-custom.yml`](../.github/workflows/sync-custom.yml)：

1. 每 2 小时查询上游最新正式版 Release，确认资产已上传。
2. 自动 `git merge refs/tags/vX.Y.Z`（`[skip ci]`）。
3. 对定制改动跑检查与 `vp run --filter t3 build:bundle`。
4. 全绿后打 `custom/vX.Y.Z-N` 标签。
5. 失败时不推送、不打 tag，并开/更新 `custom-sync` Issue。

> Git Tag 为 `custom/vX.Y.Z-N`；运行时版本为 `X.Y.Z+custom.N`。

## 冲突处理

收到 `custom-sync` Issue 时：在 `t3-custom` 分支 merge 上游 `vX.Y.Z`，解决冲突并 push；Actions 验证通过后会打标签并关闭 Issue。
