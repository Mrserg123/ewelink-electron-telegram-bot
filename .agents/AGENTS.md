# eWeLink Telegram Bot: notes for agents

README.md describes the commands, the access rules and the contract with the app. The rules that are easy to break:

1. **Old apps run the newest bot.** Every installed app downloads the `latest` release, so everything the app may pass is optional except `BOT_TOKEN` and `EWELINK_AT`.
2. **Only the owner controls the home.** Every update passes the access check in `src/bot.js` before any handler.
3. **One file.** `@vercel/ncc` bundles everything into `dist/index.js`. Load data with `require()`, not `fs`. Next to the bundle the bot may write only what the app cannot keep.
4. **No sign-in.** The session comes from the app; never ask for an eWeLink password.
5. **The token must not leak.** Log through `log()` in `index.js`, it hides the token.
6. **Texts live in `src/locales`**, all four languages at once. Replies are HTML: pass names through `escapeHtml()`.
7. **The same rules as in the app.** `src/devices.js` and `src/energy.js` mirror the app's helpers.

Stack: Telegraf 4, `@vercel/ncc`, `node:test`.
