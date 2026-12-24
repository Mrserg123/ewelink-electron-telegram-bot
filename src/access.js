/**
 * Who may use the bot. Anyone in Telegram can find a bot by its name, and it
 * controls a home, so it obeys only its owner: the first person who wrote to it.
 *
 * The owner may also use it in a group. After the owner's /start in a group,
 * the notifications go there and every member may control the devices.
 */
const fs = require("fs");

const toId = (value) => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id !== 0 ? id : null;
};

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Finds the saved owner. The app is the source of truth: a bot that was deleted and
 * created again has no owner there. Apps up to 0.2.9 save the chat but do not pass
 * it, so it is read from their settings; the user is known only from the bot's file.
 * @param {Object} options
 * @param {{chatId: *, userId: *}|null} options.appLink - passed by the app
 * @param {string} options.appSettingsFile - the settings of the app
 * @param {string} options.file - the bot's own file
 * @param {string} options.token
 */
function findLink({ appLink, appSettingsFile, file, token }) {
  const saved = readJson(file);
  let link = appLink;
  if (!link) {
    const botConfig = readJson(appSettingsFile)?.botConfig;
    if (botConfig?.token !== token) return saved;
    link = { chatId: botConfig.chatId };
  }
  if (!toId(link.userId) && toId(link.chatId) && toId(link.chatId) === toId(saved?.chatId)) {
    return saved;
  }
  return link;
}

/**
 * @param {Object} options
 * @param {{chatId: *, userId: *}} [options.link] - see findLink()
 * @param {string|null} [options.file] - where to keep the link for an app that
 *   does not keep all of it (0.2.9 and older)
 * @param {(link: {chatId: number, userId: number|null}) => void} [options.onChange]
 */
function createAccess({ link, file = null, onChange = () => {} } = {}) {
  let chatId = null;
  let userId = null;

  function set(next) {
    chatId = toId(next?.chatId);
    // The ID of a private chat is the ID of the user
    userId = toId(next?.userId) ?? (chatId > 0 ? chatId : null);
  }

  function save() {
    if (file) {
      try {
        fs.writeFileSync(file, JSON.stringify({ chatId, userId }));
      } catch {
        // The link then lives until the bot restarts
      }
    }
    onChange({ chatId, userId });
  }

  set(link);

  return {
    getChatId: () => chatId,
    getLink: () => ({ chatId, userId }),
    isLinked: () => chatId !== null || userId !== null,
    isAllowed: (ctx) =>
      (userId !== null && ctx.from?.id === userId) ||
      (chatId !== null && ctx.chat?.id === chatId),
    isOwner: (ctx) => userId !== null && ctx.from?.id === userId,
    /** Makes the sender the owner, or moves the owner's notifications to this chat. */
    linkTo(ctx) {
      if (chatId === ctx.chat.id && userId === ctx.from.id) return;
      set({ chatId: ctx.chat.id, userId: ctx.from.id });
      save();
    },
    /** The chat that an old app keeps and names in every notification. */
    adoptChat(id) {
      if (chatId !== null || userId !== null || !toId(id)) return;
      set({ chatId: id });
      save();
    },
  };
}

module.exports = { createAccess, findLink };
