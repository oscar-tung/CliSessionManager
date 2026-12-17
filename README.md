# CLI Session Manager

像 Claude Desktop 一樣，用滑鼠管理 **Claude Code**、**Antigravity (`agy`)** 與 **Codex CLI** 的桌面介面：左邊是 session 列表，右邊直接嵌入真正的終端機繼續對話。

支援 **Windows / macOS / Linux**（Electron + TypeScript + xterm.js + node-pty）。

## 功能

### 支援的 CLI
- **Claude Code**：讀取 `~/.claude/projects/*/*.jsonl`，resume 執行 `claude --resume <id>`
- **Antigravity (`agy`)**：透過 `agy conversations list / clean` 管理，resume 執行 `agy --conversation <id>`
- **Codex CLI**：讀取 `~/.codex/sessions/**/rollout-*.jsonl`（或 `$CODEX_HOME/sessions`），resume 執行 `codex resume <id>`

### 列表與管理
- **分組與檢視切換**：
  - Claude / Codex 支援切換「**專案 / 時間**」檢視；專案模式會自動將 worktree 併回主專案、家目錄顯示為 `~ (家目錄)`，並把暫存區與未指定目錄收進最底下的「無資料夾 / 暫存」群組。
  - Antigravity 依時間（今天 / 昨天 / 過去 7 天 / 過去 30 天 / 更早）分組。
- **搜尋、釘選與改名**：即時搜尋標題／目錄／ID；右鍵或上方標題列可釘選到最上方、重新命名（也可隨時還原原標題）。
- **開新 session（`Ctrl/⌘+N`）**：可選擇「不指定資料夾，直接開始」或「選擇專案資料夾…」。
- **刪除與清理（`🧹`）**：
  - 單筆刪除（滑過按 `🗑` 或右鍵刪除），皆會跳出確認視窗。
  - 快速清理 **7 天前** 或 **30 天前** 的 session（自動保護已釘選項目），也可切換「手動多選模式」批次勾選刪除。

### 終端機與多工提醒
- **多 session 並存**：可同時開啟多個 session 並在背景保留執行（綠點＝執行中），切換不會中斷。
- **背景狀態提示與桌面通知（`🔔`）**：背景 session 有新回覆停下來或等待輸入時，側欄亮起**橘點**並跳系統原生通知（Windows / macOS / Linux 皆支援）；點一下通知直接切回該對話，工具列可隨時靜音。
- **拖曳檔案貼路徑**：將檔案或資料夾拖進終端機自動加引號並貼入路徑。
- **點擊網址開啟**：終端機內出現的 URL 按 `Ctrl+點擊`（macOS 為 `⌘+點擊`）直接以預設瀏覽器開啟。
- **快捷操作**：右鍵可複製 resume 指令或開啟工作目錄；程序結束後按 `Enter` 可直接重新啟動。

## 前置需求

- Node.js 20+
- 欲管理的 CLI（`claude`、`agy`、`codex`）已安裝並在 `PATH` 中

## 開發

```bash
npm install
npm run dev        # 開發模式 (HMR)
npm run typecheck  # TypeScript 型別檢查
npm run build      # 建置到 out/
npm start          # 執行建置結果
```

按 `F12` 可開啟 DevTools。

## 打包

### 本機打包

在各自的平台上執行（`@lydell/node-pty` 會依平台安裝對應的原生模組）：

```bash
npm run dist:win     # release/*.exe (NSIS 安裝檔 + 單檔免安裝版)
npm run dist:mac     # release/*.dmg, *.zip
npm run dist:linux   # release/*.AppImage, *.deb
```

### GitHub Actions 三平台自動打包

專案已內附 [`.github/workflows/release.yml`](.github/workflows/release.yml)：

- **推版自動發布**：推一個 `v` 開頭的 tag，會自動編譯 Windows / macOS / Linux 並建立 GitHub Release：
  ```bash
  git tag v0.1.0
  git push origin v0.1.0
  ```
- **手動打包下載**：到 GitHub 的 **Actions → Build & Release → Run workflow**，完成後從該次執行的 Artifacts 下載。

> **macOS 首次開啟提示**：由於未附加 Apple 開發者簽章，第一次打開若顯示無法驗證開發者，請右鍵選「打開」，或在終端機執行：
> ```bash
> xattr -cr "/Applications/CLI Session Manager.app"
> ```

## 專案結構

```text
.github/workflows/release.yml   三平台自動打包流程
src/
  main/
    index.ts                    Electron 主程序、IPC、原生通知、metadata 持久化
    pty.ts                      node-pty 終端機生命週期管理
    shellEnv.ts                 macOS/Linux 讀取 login shell PATH 並清理巢狀環境變數
    providers/
      claude.ts                 掃描與刪除 ~/.claude/projects JSONL
      agy.ts                    呼叫 agy conversations list / clean
      codex.ts                  掃描與刪除 ~/.codex/sessions JSONL
  preload/
    index.ts                    contextBridge API 與 webUtils.getPathForFile
  renderer/
    index.html                  主介面與彈窗
    src/main.ts                 側欄、分組、xterm.js、拖曳、通知偵測
    src/style.css               樣式
  shared/
    types.ts                    共用型別定義
```

## 備註

- 自訂標題、釘選狀態與 agy 記憶的工作目錄儲存在 Electron `userData/session-meta.json`。
- 關閉主視窗時會自動結束所有執行中的背景終端機程序，但對話紀錄皆已保存在各 CLI 本機目錄中，下次開啟可直接接續。
- 從 Claude Code 或 agy 內部啟動本程式時，會自動清除 `CLAUDECODE`、`CLAUDE_CODE_*`、`ANTIGRAVITY_*` 等環境變數，避免子 CLI 誤判為巢狀執行。
