# eWeLink Telegram Bot

Telegram bot for the [eWeLink Desktop V2](https://github.com/Mrserg123/ewelink-react-update) application. The app downloads the bot as one file and runs it; the bot controls eWeLink devices and sends notifications. It speaks English, Ukrainian, Russian and Polish.

## Commands

| Command | Action |
| --- | --- |
| `/devices` | Devices with on/off buttons |
| `/status` | Status of all devices |
| `/energy` | Power, consumption and cost |
| `/alloff` | Turn off all devices (asks first) |
| `/on ID [channel]`, `/off ID [channel]` | Switch a device or one channel |
| `/help` | List of commands |

## Access

Anyone in Telegram can find a bot by its name, so the bot obeys only its owner: the first person who writes to it. After the owner's `/start` in a group, the notifications go to that group and its members may control the devices. To change the owner, delete the bot in the app and create it again.

## Contract with the app

The app starts the bot with `child_process.fork()`. The bot has no sign-in of its own: the app passes its eWeLink session.

**Every installed version of the app downloads the `latest` release**, so a new bot must work with old apps too. Variables and messages may be added, not renamed or made required.

### Environment

| Variable | Meaning |
| --- | --- |
| `BOT_TOKEN` | Required. Token from @BotFather |
| `EWELINK_AT` | Required. eWeLink access token |
| `EWELINK_REGION` | `eu`, `us`, `as` or `cn` |
| `EWELINK_APPID` | App ID that issued the session; the built-in one when empty |
| `BOT_NAME` | Name in the welcome text |
| `BOT_LANGUAGE` | Language of the app; when empty, the language of the user's Telegram |
| `BOT_CURRENCY`, `BOT_KWH_PRICE` | For the cost in `/energy` |
| `BOT_CHAT_ID`, `BOT_USER_ID` | The saved owner, empty when there is none. Apps up to 0.2.9 do not pass them: the bot reads the chat from their `config.json` and keeps the user in `owner-<bot id>.json` next to itself |

### IPC messages

From the bot:

- `{ type: "log", level, message, timestamp }`
- `{ type: "status", status: "running" | "stopped" }`
- `{ type: "chat_id", chatId, userId }`: the owner or the notification chat has changed

From the app:

- `{ type: "notify", message, chatId }`: `*name*` in the message becomes bold
- `{ type: "config", currency, kwhPrice, language }`
- `{ type: "credentials", at, region, appId }`: the session was renewed

## Development

```
npm install
npm test
```

`npm test` builds `dist/index.js` with `@vercel/ncc` and runs all tests. `test/bundle.test.js` starts the built file like the app does, with local stand-ins for Telegram and eWeLink. To run it under the app's Electron, set `BOT_TEST_RUNTIME` to the path of the Electron executable.

`src/devices.js` and `src/energy.js` mirror helpers of the desktop app.

## Release

```
npm version patch
git push origin main --follow-tags
```

A `v*` tag starts `.github/workflows/release.yml`: it runs the tests and attaches `bot-bundle.js` to the release. Users get the new bot the next time they start it.
