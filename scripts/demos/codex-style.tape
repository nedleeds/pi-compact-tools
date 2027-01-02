# A live Pi turn: folded exploration, streamed command output, and completed-turn replay.
Output scripts/demos/out/codex-style/
Source scripts/demos/common.tape
Hide
Type@0ms "cd $DEMO_DIR && clear && pi --approve --no-extensions -e ./extensions/compact-tools.ts --no-mcp --no-skills --no-prompt-templates --no-context-files --theme ./themes/github-dark-pro.json --use-theme github-dark-pro --tools read,bash,edit --append-system-prompt $DEMO_PROMPTS/codex-style.md" Enter
Sleep 4s
Type@0ms "Inspect the greeting helper, check streamed shell output, then update the greeting." Enter
Wait+Screen@120s /Running printf/
Show
Sleep 1s
Ctrl+O
Sleep 3s
Ctrl+O
Wait+Screen@120s /Both shell chunks arrived in order/
Sleep 2s
Ctrl+O
Sleep 3s
Ctrl+O
Sleep 1.5s
