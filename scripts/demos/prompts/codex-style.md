This is a real terminal demonstration in a disposable workspace. Do not modify files or call any tool other than the three specified below. Use direct calls, not codemode. Follow this order and do not retry.

1. Say exactly `I’ll inspect the greeting helper and its configuration.` Then call these two tools in order, without another progress message between them:
   - read: `demo/greet.ts`
   - read: `demo/config.json`
2. After both calls finish, say exactly `I’ll check that shell output arrives in two chunks.` Then issue one bash call with exactly this command: `printf 'first chunk\n'; sleep 6; printf 'second chunk\n'`
3. After the Bash call finishes, reply with exactly `The greeting and configuration match. Both shell chunks arrived in order.`
