const { Telegraf } = require("telegraf");
const { buildSwitchParams, hasOutlet, isMultiChannel, toSwitchableDevices } = require("./devices");
const { ENERGY_STATUS_FIELDS, hasPowerMonitoring } = require("./energy");
const { DEFAULT_LANGUAGE, LANGUAGES, matchLanguage, translate } = require("./i18n");
const { MAX_MESSAGE_LENGTH, notificationToHtml, paginate, toToast } = require("./text");
const { createViews } = require("./views");

const CONTROL_COMMANDS = ["on", "off", "alloff"];
const MAX_CONFLICTS = 5;
const RETRY_DELAY = 5000;
const MAX_RETRY_DELAY = 60000;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isInvalidToken = (error) => [401, 404].includes(error?.response?.error_code);

/**
 * @param {Object} options
 * @param {string} options.token
 * @param {string} options.name
 * @param {Object} options.api - createEwelinkApi()
 * @param {Object} options.access - createAccess()
 * @param {{language: string|null, currency: string, price: number}} options.settings -
 *   live object: the app may change it while the bot runs
 * @param {(level: string, message: string) => void} options.log
 * @param {Object} [options.telegram] - Telegraf's Telegram client options
 */
function createBot({ token, name, api, access, settings, log, telegram }) {
  const bot = new Telegraf(token, telegram ? { telegram } : undefined);
  // Updates that came while the bot was off. A switch pressed hours ago must not work now.
  let staleUpdates = 0;

  const createT = (language) => (key, values) => translate(language, key, values);
  /** The language of the app, or else of the person's Telegram. */
  const getLanguage = (ctx) =>
    settings.language || matchLanguage(ctx?.from?.language_code) || DEFAULT_LANGUAGE;
  const logT = (level, key, values) => log(level, createT(getLanguage())(key, values));

  // --- Access ---

  bot.use(async (ctx, next) => {
    ctx.isStale = staleUpdates > 0;
    if (staleUpdates > 0) staleUpdates -= 1;
    if (!ctx.from || !ctx.chat) return;

    ctx.t = createT(getLanguage(ctx));
    ctx.views = createViews(ctx.t);

    if (!access.isLinked()) {
      access.linkTo(ctx);
      logT("info", "log_linked", { user: ctx.from.username || ctx.from.id });
      if (settings.language) registerMenu();
    }
    if (access.isAllowed(ctx)) {
      await next();
      return;
    }

    if (ctx.callbackQuery) {
      await ctx.answerCbQuery(ctx.t("access_denied"), { show_alert: true });
    } else if (ctx.chat.type === "private") {
      logT("warn", "log_denied", { user: ctx.from.username || ctx.from.id });
      await ctx.reply(`🔒 ${ctx.t("access_denied")}`);
    }
  });

  // --- Replies ---

  const send = (ctx, text, rows = []) =>
    ctx.reply(text, {
      parse_mode: "HTML",
      ...(rows.length > 0 && { reply_markup: { inline_keyboard: rows } }),
    });

  async function sendList(ctx, title, items) {
    for (const page of paginate(title, items)) await send(ctx, page.text, page.rows);
  }

  /** Runs a command and tells the user when eWeLink refused it. */
  const command = (commandName, handler) =>
    bot.command(commandName, async (ctx) => {
      log("info", `/${commandName}`);
      if (ctx.isStale && CONTROL_COMMANDS.includes(commandName)) {
        await ctx.reply(`⏱ ${ctx.t("stale")}`);
        return;
      }
      try {
        await handler(ctx);
      } catch (error) {
        if (!error.kind) throw error;
        log("error", `/${commandName}: ${error.message}`);
        await ctx.reply(ctx.views.errorText(error).slice(0, MAX_MESSAGE_LENGTH));
      }
    });

  /** Only a hint: a failure must not stop the command. */
  const showTyping = (ctx) => ctx.sendChatAction("typing").catch(() => {});

  const getDevices = async () => toSwitchableDevices(await api.getThings());

  // --- Commands ---

  command("start", async (ctx) => {
    // The owner's /start chooses the chat for notifications
    if (access.isOwner(ctx)) access.linkTo(ctx);
    await send(ctx, ctx.views.welcome(name));
  });

  command("help", (ctx) => send(ctx, ctx.views.commandList()));

  command("devices", async (ctx) => {
    await showTyping(ctx);
    const devices = await getDevices();
    if (devices.length === 0) return ctx.reply(ctx.t("no_devices"));
    return sendList(
      ctx,
      `📱 <b>${ctx.t("devices_title")}</b>`,
      devices.map((device, index) => ({
        text: ctx.views.deviceBlock(device, index),
        rows: ctx.views.deviceButtons(device),
      })),
    );
  });

  command("status", async (ctx) => {
    await showTyping(ctx);
    const devices = await getDevices();
    if (devices.length === 0) return ctx.reply(ctx.t("no_devices"));
    return sendList(
      ctx,
      `📊 <b>${ctx.t("status_title")}</b>`,
      devices.map((device, index) => ({ text: ctx.views.deviceBlock(device, index) })),
    );
  });

  command("energy", async (ctx) => {
    const devices = (await getDevices()).filter(hasPowerMonitoring);
    if (devices.length === 0) {
      await ctx.reply(ctx.t("no_energy_devices"));
      return;
    }
    // Each device takes its own request, half a second apart
    await ctx.reply(`⏳ ${ctx.t("energy_loading")}`);

    const items = [];
    for (const device of devices) {
      // The device list has no consumption history
      const fresh = await api.getDeviceParams(device.deviceid, ENERGY_STATUS_FIELDS).catch((error) => {
        if (error.kind === "auth" || error.kind === "quota") throw error;
        log("warn", `/energy ${device.deviceid}: ${error.message}`);
        return {};
      });
      const params = { ...device.params, ...fresh };
      items.push({ text: ctx.views.energyBlock({ ...device, params }, settings) });
    }
    await sendList(ctx, ctx.views.energyTitle(settings), items);
  });

  /**
   * @param {number|null} outlet - channel index from 0
   * @returns {Promise<string>} the result as plain text
   */
  async function switchDevice(ctx, deviceId, state, outlet) {
    // Fresh state: the command repeats the state of the other channels
    const device = (await getDevices()).find((item) => item.deviceid === deviceId);
    if (!device) return `❌ ${ctx.t("not_found", { id: deviceId })}`;
    if (outlet !== null && isMultiChannel(device) && !hasOutlet(device, outlet)) {
      return `❌ ${ctx.t("no_channel", { number: outlet + 1 })}`;
    }

    const channel = isMultiChannel(device) ? outlet : null;
    const target = ctx.views.targetName(device, channel);
    if (!device.online) return `🔴 ${target}: ${ctx.t("offline")}`;

    await api.setDeviceParams(deviceId, buildSwitchParams(device, state, channel));
    return `${state === "on" ? "⚡" : "💤"} ${target}: ${ctx.t(state)}`;
  }

  for (const state of ["on", "off"]) {
    command(state, async (ctx) => {
      const [, deviceId, channel] = ctx.message.text.trim().split(/\s+/);
      if (!deviceId) {
        await send(ctx, ctx.t("usage", { command: state }));
        return;
      }
      if (channel !== undefined && !/^[1-9]\d?$/.test(channel)) {
        await ctx.reply(`❌ ${ctx.t("no_channel", { number: channel })}`);
        return;
      }
      const outlet = channel === undefined ? null : Number(channel) - 1;
      await ctx.reply(await switchDevice(ctx, deviceId, state, outlet));
    });
  }

  command("alloff", async (ctx) => {
    const { text, rows } = ctx.views.allOffConfirm();
    await send(ctx, text, rows);
  });

  /** Like "Turn off all" in the app's tray menu. */
  async function turnOffAll(ctx) {
    const devices = await getDevices();
    const reachable = devices.filter((device) => device.online);
    const obeyed =
      reachable.length > 0
        ? await api.setManyDevicesParams(
            reachable.map((device) => ({
              id: device.deviceid,
              params: buildSwitchParams(device, "off"),
            })),
          )
        : new Set();
    return ctx.views.allOffResult(
      devices.length,
      devices.filter((device) => !obeyed.has(device.deviceid)),
    );
  }

  // --- Buttons ---

  /** Answers the press in any case, or the button would show a spinner. */
  const action = (pattern, handler) =>
    bot.action(pattern, async (ctx) => {
      if (ctx.isStale) {
        // Telegram refuses an answer to an old press: the message then stays as it was
        await ctx.answerCbQuery(toToast(`⏱ ${ctx.t("stale")}`)).catch(() => {});
        return;
      }
      try {
        await handler(ctx);
      } catch (error) {
        if (!error.kind) throw error;
        log("error", `${ctx.match[0]}: ${error.message}`);
        await ctx.answerCbQuery(toToast(ctx.views.errorText(error)), { show_alert: true });
      }
    });

  action(/^(on|off)_([^_]+)(?:_(\d+))?$/, async (ctx) => {
    const [, state, deviceId, outlet] = ctx.match;
    const result = await switchDevice(
      ctx,
      deviceId,
      state,
      outlet === undefined ? null : Number(outlet),
    );
    log("info", result);
    await ctx.answerCbQuery(toToast(result));
  });

  action("alloff_no", async (ctx) => {
    await ctx.answerCbQuery();
    await ctx.editMessageText(ctx.t("cancelled"));
  });

  action("alloff_yes", async (ctx) => {
    await ctx.answerCbQuery();
    // The buttons go away at once, so that a second press cannot repeat the command
    await ctx.editMessageText(`⏳ ${ctx.t("alloff_progress")}`);
    let result;
    try {
      result = await turnOffAll(ctx);
    } catch (error) {
      if (!error.kind) throw error;
      result = ctx.views.errorText(error);
    }
    log("info", result);
    await ctx.editMessageText(result.slice(0, MAX_MESSAGE_LENGTH));
  });

  bot.catch((error) => {
    log("error", error.message);
  });

  // --- Life cycle ---

  /** The command menu: by the person's Telegram language, for the owner by the app's. */
  async function registerMenu() {
    const getMenu = (language) => createViews(createT(language)).menu();
    try {
      await bot.telegram.setMyCommands(getMenu(DEFAULT_LANGUAGE));
      for (const language of LANGUAGES) {
        if (language !== DEFAULT_LANGUAGE) {
          await bot.telegram.setMyCommands(getMenu(language), { language_code: language });
        }
      }
      const chatId = access.getChatId();
      if (settings.language && chatId) {
        await bot.telegram.setMyCommands(getMenu(settings.language), {
          scope: { type: "chat", chat_id: chatId },
        });
      }
    } catch (error) {
      log("warn", `setMyCommands: ${error.message}`);
    }
  }

  /** Without a network, e.g. right after the computer starts, waits for it. */
  async function connect() {
    for (let attempt = 0; ; attempt += 1) {
      try {
        bot.botInfo = await bot.telegram.getMe();
        return;
      } catch (error) {
        if (isInvalidToken(error)) throw error;
        const pause = Math.min(RETRY_DELAY * 2 ** attempt, MAX_RETRY_DELAY);
        logT("warn", "log_no_connection", { error: error.message, seconds: pause / 1000 });
        await wait(pause);
      }
    }
  }

  let isStopping = false;

  /**
   * Works until stop().
   * @param {() => void} onRunning
   * @returns {Promise<void>} rejects when the bot cannot work at all
   */
  async function run(onRunning) {
    logT("info", "log_starting", { name });
    await connect();
    logT("info", "log_running", { username: bot.botInfo.username });
    onRunning();
    registerMenu();

    let conflicts = 0;
    while (!isStopping) {
      staleUpdates = await bot.telegram
        .getWebhookInfo()
        .then((info) => info.pending_update_count || 0)
        .catch(() => 0);
      try {
        await bot.launch({ allowedUpdates: ["message", "callback_query"] });
        return;
      } catch (error) {
        if (isInvalidToken(error)) throw error;
        // The previous process may hold its connection for a few seconds
        if (error?.response?.error_code === 409) {
          conflicts += 1;
          if (conflicts >= MAX_CONFLICTS) throw error;
        }
        log("warn", error.message);
        await wait(RETRY_DELAY);
      }
    }
  }

  function stop(reason) {
    isStopping = true;
    try {
      bot.stop(reason);
    } catch {
      // It has not started polling yet
    }
  }

  async function notify(message, appChatId) {
    // Old apps do not pass the chat at start, only here
    access.adoptChat(appChatId);
    const chatId = access.getChatId();
    if (!chatId) {
      logT("warn", "log_no_chat");
      return;
    }
    try {
      await bot.telegram.sendMessage(chatId, notificationToHtml(message), { parse_mode: "HTML" });
    } catch (error) {
      logT("error", "log_notify_failed", { error: error.message });
    }
  }

  /** The reason why run() failed, for the app's log. */
  function describeFailure(error) {
    const t = createT(getLanguage());
    if (isInvalidToken(error)) return t("log_invalid_token");
    if (error?.response?.error_code === 409) return t("log_conflict");
    return error.message;
  }

  return { bot, run, stop, notify, registerMenu, describeFailure, logT };
}

module.exports = { createBot };
