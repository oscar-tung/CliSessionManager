cask "cli-session-manager" do
  version "0.4.0"
  sha256 "ee690114f6b4393d045753876b28b782b4059c53ad178c3d50c2fe8fa244438d"

  url "https://github.com/oscar-tung/CliSessionManager/releases/download/v0.4.0/cli-session-manager-0.4.0-mac-arm64.dmg"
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
