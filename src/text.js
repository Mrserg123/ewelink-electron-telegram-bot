const MAX_MESSAGE_LENGTH = 4096;
const MAX_TOAST_LENGTH = 200;
// Telegram does not document its limit of buttons; long keyboards are also unusable
const MAX_KEYBOARD_ROWS = 30;

function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * The app writes notifications as "... *device name* ...". The name is not escaped,
 * so names like "lamp_1" break Telegram's Markdown; HTML is safe for any name.
 */
function notificationToHtml(message) {
  return escapeHtml(message).replace(/\*([\s\S]+)\*/, "<b>$1</b>");
}

function toToast(text) {
  const chars = Array.from(text);
  return chars.length > MAX_TOAST_LENGTH
    ? `${chars.slice(0, MAX_TOAST_LENGTH - 1).join("")}…`
    : text;
}

/**
 * Splits a list into messages that Telegram accepts.
 * @param {string} title
 * @param {Array<{text: string, rows?: Array}>} items - a text block and its button rows
 * @returns {Array<{text: string, rows: Array}>}
 */
function paginate(title, items) {
  const pages = [];
  let page = { text: title, rows: [] };
  let isEmpty = true;

  for (const { text, rows = [] } of items) {
    const tooLong = page.text.length + 2 + text.length > MAX_MESSAGE_LENGTH;
    const tooManyRows = page.rows.length + rows.length > MAX_KEYBOARD_ROWS;
    if (!isEmpty && (tooLong || tooManyRows)) {
      pages.push(page);
      page = { text, rows: [...rows] };
    } else {
      page.text += `\n\n${text}`;
      page.rows.push(...rows);
    }
    isEmpty = false;
  }
  pages.push(page);
  return pages;
}

module.exports = {
  MAX_MESSAGE_LENGTH,
  MAX_KEYBOARD_ROWS,
  escapeHtml,
  notificationToHtml,
  toToast,
  paginate,
};
