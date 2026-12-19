cask "cli-session-manager" do
  version "0.3.0"
  sha256 "61eca34a95d766a3df436bbe99f3246a1414018bf98d51adead02dacdeb7705e"

  url "https://github.com/oscar-tung/CliSessionManager/releases/download/v0.3.0/cli-session-manager-0.3.0-mac-arm64.dmg"
  name "CLI Session Manager"
  desc "Desktop UI to browse, resume and delete Claude Code, Antigravity, and Codex CLI sessions"
  homepage "https://github.com/oscar-tung/CliSessionManager"

  app "CLI Session Manager.app"

  postflight do
    system_command "/usr/bin/xattr",
                   args: ["-dr", "com.apple.quarantine", "#{appdir}/CLI Session Manager.app"],
                   sudo: false,
                   must_succeed: false
  end

  zap trash: [
    "~/Library/Application Support/cli-session-manager",
    "~/Library/Preferences/com.local.cli-session-manager.plist",
    "~/Library/Saved Application State/com.local.cli-session-manager.savedState",
  ]
end
