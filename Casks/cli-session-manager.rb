cask "cli-session-manager" do
  version "0.2.0"
  sha256 "c0e270de0f683acef29c22d070984674b0184a5b26392fdbdb88027af084c673"

  url "https://github.com/oscar-tung/CliSessionManager/releases/download/v0.2.0/cli-session-manager-0.2.0-mac-arm64.dmg"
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
