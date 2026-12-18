<div align="center">

# CLI Session Manager

**A desktop interface for managing Claude Code, Antigravity, and Codex CLI sessions.**

[![Release](https://img.shields.io/github/v/release/oscar-tung/CliSessionManager?style=flat-square)](https://github.com/oscar-tung/CliSessionManager/releases)
[![Build](https://img.shields.io/github/actions/workflow/status/oscar-tung/CliSessionManager/release.yml?style=flat-square&label=build)](https://github.com/oscar-tung/CliSessionManager/actions)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue?style=flat-square)](#安裝--更新--解除安裝)
[![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)](package.json)

</div>

---

像 Claude Desktop 一樣，用滑鼠瀏覽、切換、搜尋、清理與接續多個 AI CLI 的對話紀錄。本程式在背景直接呼叫你本機已安裝的官方 CLI，提供一致的原生對話介面與互動選單。

## 支援的 CLI

| CLI | Session 來源 | 繼續對話指令 |
|---|---|---|
| **Claude Code** | `~/.claude/projects/*/*.jsonl` | `claude --resume <id>` |
| **Antigravity (`agy`)** | `agy conversations list` | `agy --conversation <id>` |
| **Codex CLI** | `~/.codex/sessions/**/rollout-*.jsonl` | `codex resume <id>` |

## 主要功能

- **多 Session 並存**：同時開啟多個對話並在背景執行，切換分頁與對話不中斷。
- **動態模型與思考強度**：自動讀取各帳號實際可用模型，支援 Antigravity **Orchestrator（Planner + Executor 雙模型與各自思考強度）**。
- **原生 `/` 指令與 Skills**：支援 `/model`、`/mode`、`/effort`、`/mcp`（清單、狀態檢查、驗證、啟用/停用與移除）以及自訂 Skills。
- **未安裝偵測**：未安裝的 CLI 分頁會顯示安裝提示而非錯誤訊息。
- **彈性分組與清理**：支援「專案 / 時間」檢視切換、即時搜尋、釘選置頂、改名、手動多選及 7 天 / 30 天快速清理（自動保護已釘選項目）。
- **便利操作與通知**：支援拖曳檔案自動帶入路徑、點擊網址直接開啟、在系統原生終端機開啟接續對話，以及跨平台桌面通知。

## 安裝 / 更新 / 解除安裝

### Windows（推薦：Scoop，免跳 SmartScreen 警告）

```powershell
# 安裝
scoop bucket add csm https://github.com/oscar-tung/CliSessionManager
scoop install csm/cli-session-manager

# 更新
scoop update cli-session-manager

# 解除安裝
scoop uninstall cli-session-manager
```

### macOS（推薦：Homebrew Cask，含 ad-hoc 簽章並自動移除隔離標記）

```bash
# 安裝
brew tap oscar-tung/csm https://github.com/oscar-tung/CliSessionManager.git
brew install --cask --no-quarantine oscar-tung/csm/cli-session-manager

# 更新
brew upgrade --cask cli-session-manager

# 解除安裝
brew uninstall --cask cli-session-manager
```

### Linux（AppImage 安裝腳本）

```bash
# 安裝 / 更新
curl -fsSL https://raw.githubusercontent.com/oscar-tung/CliSessionManager/main/scripts/install-linux.sh | sh

# 解除安裝
curl -fsSL https://raw.githubusercontent.com/oscar-tung/CliSessionManager/main/scripts/install-linux.sh | sh -s -- --uninstall
```

### 直接下載（GitHub Releases）

也可前往 [Releases](https://github.com/oscar-tung/CliSessionManager/releases) 直接下載單一平台檔案（附 `SHA256SUMS.txt` 校驗碼）：

| 平台 | 檔案格式 | 說明 |
|---|---|---|
| **Windows** | `cli-session-manager-*-win-x64.zip` | 解壓前建議右鍵「內容 → 解除封鎖」以避免 SmartScreen 攔截 |
| **macOS** | `cli-session-manager-*-mac-arm64.dmg` | 拖進 Applications；若被 Gatekeeper 擋下請執行 `xattr -cr "/Applications/CLI Session Manager.app"` |
| **Linux** | `cli-session-manager-*-linux-x64.AppImage` | 加上執行權限 `chmod +x` 後直接執行 |

## 前置需求

- 需由使用者在本機自行安裝並登入對應的官方 CLI（`claude`、`agy`、`codex`），且執行檔位於 `PATH` 中。
- 本程式僅在個人本機環境透過官方 CLI 執行檔（headless / print 與 subcommand 模式）進行互動，**不**擷取或代理轉發認證 Token，僅供個人本機開發使用。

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
