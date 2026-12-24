/**
 * eWeLink Telegram bot. The desktop app downloads it as one file and runs it with
 * child_process.fork(). See README.md for the environment and the IPC messages.
 */
// The app shows stderr as errors, and these warnings are about Telegraf's dependencies
process.noDeprecation = true;

const path = require("path");
const { createAccess, findLink } = require("./src/access");
const { createBot } = require("./src/bot");
const { createEwelinkApi } = require("./src/ewelinkApi");
const { matchLanguage, translate, DEFAULT_LANGUAGE } = require("./src/i18n");

const { env } = process;

function sendToApp(message) {
  if (process.send && process.connected) process.send(message);
}

/** The app also shows stdout, so a line goes either to the app or to the console. */
function log(level, text) {
  // Error texts of the HTTP client may contain the address with the token
  const message = env.BOT_TOKEN ? text.split(env.BOT_TOKEN).join("[token]") : text;
  if (process.send) {
    sendToApp({ type: "log", level, message, timestamp: new Date().toISOString() });
  } else {
    console.log(`[${level.toUpperCase()}] ${message}`);
  }
}

const settings = {
  language: matchLanguage(env.BOT_LANGUAGE),
  currency: env.BOT_CURRENCY || "USD",
  price: parseFloat(env.BOT_KWH_PRICE) || 0,
};

/** Reports the end and lets the last IPC messages leave before the exit. */
function exit(code) {
  if (!process.send || !process.connected) process.exit(code);
  process.send({ type: "status", status: "stopped" }, () => process.exit(code));
  setTimeout(() => process.exit(code), 1000);
}

function main() {
  const missing = ["BOT_TOKEN", "EWELINK_AT"].filter((name) => !env[name]);
  if (missing.length > 0) {
    const key = missing[0] === "BOT_TOKEN" ? "log_invalid_token" : "log_no_session";
    log("error", translate(settings.language || DEFAULT_LANGUAGE, key));
    exit(1);
    return;
  }

  // Apps up to 0.2.9 do not pass the owner and keep only a part of it
  const appKeepsLink = env.BOT_CHAT_ID !== undefined;
  const botDir = path.dirname(process.argv[1]);
  const ownerFile = path.join(botDir, `owner-${env.BOT_TOKEN.split(":")[0]}.json`);
  const sendLink = (link) => sendToApp({ type: "chat_id", ...link });
  const access = createAccess({
    link: findLink({
      appLink: appKeepsLink ? { chatId: env.BOT_CHAT_ID, userId: env.BOT_USER_ID } : null,
      appSettingsFile: path.join(botDir, "../config.json"),
      file: ownerFile,
      token: env.BOT_TOKEN,
    }),
    file: appKeepsLink ? null : ownerFile,
    onChange: sendLink,
  });
  // The app was updated and does not know the user yet
  if (appKeepsLink && access.isLinked() && !env.BOT_USER_ID) sendLink(access.getLink());

  const api = createEwelinkApi({
    at: env.EWELINK_AT,
    region: env.EWELINK_REGION,
    appId: env.EWELINK_APPID,
  });

  const bot = createBot({
    token: env.BOT_TOKEN,
    name: env.BOT_NAME || "eWeLink Bot",
    api,
    access,
    settings,
    log,
  });

  function updateConfig({ currency, kwhPrice, language }) {
    if (currency) settings.currency = currency;
    if (kwhPrice !== undefined) settings.price = parseFloat(kwhPrice) || 0;
    if (language && matchLanguage(language) !== settings.language) {
      settings.language = matchLanguage(language);
      bot.registerMenu();
    }
    bot.logT("info", "log_config");
  }

  process.on("message", (message) => {
    if (message?.type === "notify") bot.notify(message.message, message.chatId);
    if (message?.type === "config") updateConfig(message);
    if (message?.type === "credentials" && message.at) api.setCredentials(message);
  });

  const stop = (reason) => {
    bot.stop(reason);
    exit(0);
  };
  process.once("SIGINT", () => stop("SIGINT"));
  process.once("SIGTERM", () => stop("SIGTERM"));
  process.once("disconnect", () => stop("disconnect"));
  process.on("unhandledRejection", (error) => log("error", error?.message || String(error)));

  bot
    .run(() => sendToApp({ type: "status", status: "running" }))
    .catch((error) => {
      log("error", bot.describeFailure(error));
      exit(1);
    });
}

main();
