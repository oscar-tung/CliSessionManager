import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    'win-file': { type: 'string' },
    'win-sha': { type: 'string' },
    'mac-file': { type: 'string' },
    'mac-sha': { type: 'string' }
  }
})

const version = (values.version || '0.2.0').replace(/^v/, '')
const winFile = values['win-file'] || `cli-session-manager-${version}-win-x64.zip`
const winSha = values['win-sha'] || '0'.repeat(64)
const macFile = values['mac-file'] || `cli-session-manager-${version}-mac-arm64.dmg`
const macSha = values['mac-sha'] || '0'.repeat(64)

const repo = 'https://github.com/oscar-tung/CliSessionManager'
const baseUrl = `${repo}/releases/download/v${version}`

const scoopManifest = {
  version,
  description: 'Desktop UI to browse, resume and delete Claude Code / Antigravity / Codex CLI sessions',
  homepage: repo,
  license: 'MIT',
  architecture: {
    '64bit': {
      url: `${baseUrl}/${winFile}`,
      hash: winSha
    }
  },
  shortcuts: [['CLI Session Manager.exe', 'CLI Session Manager']],
  checkver: 'github',
  autoupdate: {
    architecture: {
      '64bit': {
        url: `${repo}/releases/download/v$version/cli-session-manager-$version-win-x64.zip`
      }
    }
  }
}

const caskContent = `cask "cli-session-manager" do
  version "${version}"
  sha256 "${macSha}"

  url "${baseUrl}/${macFile}"
  name "CLI Session Manager"
  desc "Desktop UI to browse, resume and delete Claude Code, Antigravity, and Codex CLI sessions"
  homepage "${repo}"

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
`

const root = process.cwd()
mkdirSync(join(root, 'bucket'), { recursive: true })
mkdirSync(join(root, 'Casks'), { recursive: true })

writeFileSync(join(root, 'bucket', 'cli-session-manager.json'), JSON.stringify(scoopManifest, null, 2) + '\n', 'utf8')
writeFileSync(join(root, 'Casks', 'cli-session-manager.rb'), caskContent, 'utf8')

console.log(`Updated Scoop manifest and Homebrew Cask for v${version}`)
