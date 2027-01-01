# t3-custom

> **非官方个人定制 Fork（Unofficial Fork）**  
> 本仓库基于 [pingdotgg/t3code](https://github.com/pingdotgg/t3code) 的 MIT 开源源码自动同步并附加个人定制改动，**与 T3 Tools, Inc. 无任何关联、授权或背书**（Not affiliated with, endorsed by, or maintained by T3 Tools, Inc.）。如需官方原版，请前往 [官方仓库](https://github.com/pingdotgg/t3code) 或 [t3.codes](https://t3.codes)。

自动跟随官方 T3 Code 正式版（GitHub Actions 每 2 小时检测、自动合并并跑通检查测试后才打 `custom/vX.Y.Z-N` 标签），本机通过 `t3-custom` 一键完成 macOS arm64 构建、固定签名与切换。

## 一键安装（macOS arm64）

```bash
curl -fsSL https://raw.githubusercontent.com/carleft/t3code/t3-custom/custom/install.sh | sh
```

上面的命令只安装 `t3-custom` 脚本本身；首次装好后，在 **macOS 系统终端** 运行 `t3-custom setup` 完成构建与切换。装好后无需保留源码仓库；日常升级已启用自定义 server 时用 `t3-custom update`，**不要**用官方 `t3 update` 或界面自动更新覆盖。

## 相比官方版的定制改动

- **本地 Codex 代理额度展示（magpie）**：展示本地代理额度，不改变原有请求路由（仅作用于本机重编的 Server + Web，官方移动端仍可能按普通额度处理）。
- **额度恢复自动清错**：收到实时用量窗口后自动清除 `probeFailed` 状态。
- **Loopback 配对模式**：新增 `t3 pair --loopback`，即使开启 LAN 或 T3 Connect 也使用本机回环地址配对，默认名称为 `loopback`。
- **内置 T3 Connect 公共配置**：构建时从 `.env.example` 自动注入 4 项生产公共配置。
- **固定 Apple Development 签名**：使用固定身份重签，升级后 macOS 辅助功能（TCC）授权不失效。
- **自动跟随官方正式版**：仅 CI 全绿才发布 `custom/v*` 标签，失败只发 Issue 告警，不推送坏版本。
- **节日主题皮肤（New Year · Night Train / Dusk）**：从 [krl-gr/upcomputer](https://github.com/krl-gr/upcomputer) 仓库的 `newYearTheme` 移植而来（MIT，固定源提交 `654b614ba576930413c4f5c1fb67689e1e9fce93`），保留原版雪林、暖光列车、小狐狸、飘雪与行驶动效，并适配 T3 的设置入口和浅/深色。在 **设置 → 外观 → 界面 → New Year theme** 选择 Night Train 或 Dusk 开启，选 Off 或切换任一常规主题即恢复；不改变默认主题与普通主题样式。未包含 Up.computer 的品牌和其它功能，许可与署名见 [`apps/web/src/newYearTheme/SOURCES.md`](./apps/web/src/newYearTheme/SOURCES.md)。

## 高频命令

| 命令                  | 说明                                          | 在哪跑             |
| --------------------- | --------------------------------------------- | ------------------ |
| `t3-custom status`    | 查看 script / server / desktop 官方 vs 自定义 | 哪都能跑           |
| `t3-custom setup`     | 首次或切到最新自定义（**首次安装后常用**）    | **macOS 系统终端** |
| `t3-custom update`    | 升级**已是自定义**的 server / 桌面前端        | **macOS 系统终端** |
| `t3-custom official`  | 切回官方 server 和/或桌面内置前端             | **macOS 系统终端** |
| `t3-custom gc`        | 清理旧构建与临时目录                          | 哪都能跑           |
| `t3-custom uninstall` | 恢复官方并卸载 `t3-custom`                    | **macOS 系统终端** |

完整 6 条命令、参数说明、自动化流程与冲突处理见 [**`custom/README.md`**](./custom/README.md)。

---

## 上游原版说明（T3 Code Upstream README）

> 以下保留上游原版 README 正文，仅作功能参考。本 Fork 请使用上方 `t3-custom` 安装与升级，勿直接运行下方官方安装命令。

T3 Code runs the coding agents on your machine and gives them one fast interface. Start a thread at your desk, then approve the next step from your phone.

It works with Claude Code, Codex, OpenCode, Grok Build, Antigravity, Kiro, Pi, Muse Code, fx, GitHub Copilot, and any [ACP](./docs/user/providers-acp.md) agent. If an agent is set up on your computer, T3 Code can control it.

## What you get

- **Your subscriptions.** T3 Code does not resell tokens. It drives the agents you are already signed in to.
- **Every agent in one place.** Change models in the middle of a thread. Let Claude hand a task to Codex.
- **Desktop, web, and phone.** One server, and every client shows the same threads. There are apps for iOS and Android.
- **Remote ready.** Run agents on any machine. Connect over your local network, Tailscale, or [T3 Connect](./docs/user/remote-access.md).
- **Git built in.** Each thread can work in its own worktree. Review the diff, then commit, push, and open a pull request with one button.
- **Fast.** Performance is a feature here. We measure it, and we treat a dropped frame as a bug.
- **Open.** Source code is MIT licensed. If you don't like something, fork it under your own branding (see [Trademarks and forks](#trademarks-and-forks)).

## Install

### Desktop app

[Download T3 Code](https://t3.codes/download) for macOS, Windows, or Linux. You can also use a package manager:

| Platform       | Command                                                              |
| -------------- | -------------------------------------------------------------------- |
| macOS          | `brew install --cask t3-code`                                        |
| Windows        | `winget install T3Tools.T3Code` or `scoop install extras/t3code`     |
| Arch Linux     | `yay -S t3code-bin`                                                  |
| Nix            | `nix profile add github:NixOS/nixpkgs/nixos-unstable#t3code`         |
| Debian, Ubuntu | `.deb` from [Releases](https://github.com/pingdotgg/t3code/releases) |

If you haven't added the Extras bucket, run `scoop bucket add extras` before installing with Scoop.

### Command line

This installs the `t3` command. Run `t3` to start the server and open the web app.

```bash
curl -fsSL https://t3.codes/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://t3.codes/install.ps1 | iex
```

To try it once without an install, run `npx t3@latest`.

### Phone

Get the app from the [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code). Then follow [remote access](./docs/user/remote-access.md) to connect it to your computer.

### Sign in to an agent

T3 Code needs one agent that is installed and signed in. For example, install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`, or install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`.

[Provider setup](./docs/user/install.md#providers) has the steps for each agent. [Install T3 Code](./docs/user/install.md) covers nightly builds, AppImage, WSL, and NixOS.

## "Wait, what are you selling me?"

Nothing. We built T3 Code because we wanted the best possible development experience with agents. We were inspired by existing solutions like the Codex desktop app, Conductor, Claude Desktop and Cursor Glass, but none met our bar.

We wanted something performant, remote-ready, and truly open. If we ever go the wrong direction, we want you to have everything you need to fork the source code and build the tool that you want, under your own name and branding.

## Documentation

- [Install and first run](./docs/user/install.md)
- [Remote access from a phone or another machine](./docs/user/remote-access.md)
- [Permission modes](./docs/user/permission-modes.md)
- [Source control](./docs/user/source-control.md)
- [Connect outside agents over MCP](./docs/user/outside-agents.md)
- [FAQ](./docs/user/faq.md)

[All docs](./docs/README.md) has the full list.

## Contributing

We have limited review capacity. Small, focused fixes are the most likely to be merged. Features need an approved discussion first.

- Read [CONTRIBUTING.md](./CONTRIBUTING.md) before you report a bug or open a pull request.
- Put feature requests in [Ideas](https://github.com/pingdotgg/t3code/discussions/categories/ideas).
- Build from source with the [development runbook](./docs/operations/00_development.md#first-checkout). The [architecture overview](./docs/internals/01_architecture.md) explains how it works.
- Get help in [Discord](https://discord.gg/jn4EGJjrvv).

## License

The source code in this repository is licensed under the [MIT License](./LICENSE).

## Trademarks and forks

The MIT license applies **only to the source code**. It does not grant any rights to T3 Tools, Inc.'s trademarks, branding, or trade dress, including the **T3 Code** name, wordmark, logos, and application icons.

If you fork, redistribute, or build on T3 Code's source code:

- **Use your own branding.** Replace the T3 Code name, wordmark, logos, and application icons in any public fork, redistributed build, website, package, or app store listing.
- **Be explicitly clear that your project is unofficial.** Do not use the T3 Code name, wordmark, logo, or branding in your own projects without making it unmistakably clear that your project is unofficial and not affiliated with or endorsed by T3 Tools, Inc.

Using our name, wordmark, logo, or branding in a way that suggests official status or affiliation is trademark infringement and unlawful. **Any project indicating or implying that it is an official version of T3 Code when it is not will be pursued to the full extent of the law.**

See [TRADEMARK.md](./TRADEMARK.md) for the full trademark and branding policy.
