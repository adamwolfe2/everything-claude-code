# Claude browser automation (installed 2026-12-13)

Live copies: ~/ClaudeAutomation/{chrome.sh,scripts/bh-auto,ChromeAllow.app}, ~/Library/LaunchAgents/com.adamwolfe.{claude-chrome,chrome-allow}.plist.
Restore on a new Mac: copy chrome.sh + bh-auto back, `ln -s ~/ClaudeAutomation/scripts/bh-auto ~/.local/bin/bh-auto`,
`osacompile -o ~/ClaudeAutomation/ChromeAllow.app ../../scripts/chrome-allow-debugging.applescript`, add LSUIElement + CFBundleIdentifier
com.adamwolfe.chromeallow, `codesign --force --sign -`, grant it Accessibility, then `launchctl bootstrap gui/$(id -u)` both plists.
Re-signing ChromeAllow.app resets its Accessibility grant.
