<div align="center">

# CLI Session Manager

**A desktop interface for managing Claude Code, Antigravity, and Codex CLI sessions.**

[![Release](https://img.shields.io/github/v/release/oscar-tung/CliSessionManager?style=flat-square)](https://github.com/oscar-tung/CliSessionManager/releases)
[![Build](https://img.shields.io/github/actions/workflow/status/oscar-tung/CliSessionManager/release.yml?style=flat-square&label=build)](https://github.com/oscar-tung/CliSessionManager/actions)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue?style=flat-square)](#download)
[![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)](package.json)

</div>

---

像 Claude Desktop 一樣，用滑鼠瀏覽、切換、搜尋與清理多個 AI CLI 的對話紀錄；右側直接嵌入真正的終端機，完整保留各 CLI 原生體驗。

## 支援的 CLI

| CLI | Session 來源 | 繼續對話指令 |
|---|---|---|
| **Claude Code** | `~/.claude/projects/*/*.jsonl` | `claude --resume <id>` |
| **Antigravity (`agy`)** | `agy conversations list` | `agy --conversation <id>` |
| **Codex CLI** | `~/.codex/sessions/**/rollout-*.jsonl` | `codex resume <id>` |

## 主要功能

- **多 Session 並存**：同時開啟多個對話並在背景執行，切換不中斷。
- **彈性分組與搜尋**：支援「專案 / 時間」檢視切換、即時搜尋、釘選置頂與自訂改名。
- **快速清理**：支援單筆刪除、手動多選批次刪除，以及一鍵清理 7 天 / 30 天前紀錄（自動保護已釘選項目）。
- **免選目錄開新對話**：`Ctrl/⌘ + N` 可直接不指定資料夾開始，或瀏覽選擇專案目錄。
- **終端機體驗**：拖曳檔案自動貼上路徑、`Ctrl/⌘ + 點擊` 開啟網址。
- **跨平台桌面通知**：背景對話回覆完成或等待輸入時，側欄亮橘點並跳出系統通知（支援 Windows / macOS / Linux，可隨時靜音）。

## Download

請前往 [Releases](https://github.com/oscar-tung/CliSessionManager/releases) 下載對應平台版本：

| 平台 | 安裝版 | 免安裝版 |
|---|---|---|
| **Windows** | `*Setup*.exe`（NSIS 安裝檔） | `CLI.Session.Manager.*.exe`（單檔直接跑） |
| **macOS** | `*-arm64.dmg`（開啟後拖進 Applications） | `*-arm64-mac.zip`（解壓直接開 `.app`） |
| **Linux** | `*_amd64.deb`（Debian / Ubuntu 安裝包） | `*.AppImage`（`chmod +x` 直接執行） |

> **macOS 首次開啟提示**：由於未附加 Apple 開發者簽章，首次開啟若出現無法驗證開發者，請右鍵選「打開」或執行：
> ```bash
> xattr -cr "/Applications/CLI Session Manager.app"
> ```

## 前置需求

- 欲管理的 CLI（`claude`、`agy`、`codex`）已安裝並位於 `PATH` 中。

## 從原始碼建置

需要 Node.js 20+：

```bash
npm install
npm run dev        # 開發模式
npm run build      # 建置
npm run dist:win   # 打包 Windows（macOS: dist:mac / Linux: dist:linux）
```

## License

MIT
