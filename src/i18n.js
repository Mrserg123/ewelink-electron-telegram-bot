const LOCALES = {
  en: require("./locales/en.json"),
  uk: require("./locales/uk.json"),
  ru: require("./locales/ru.json"),
  pl: require("./locales/pl.json"),
};
const LANGUAGES = Object.keys(LOCALES);
const DEFAULT_LANGUAGE = "en";

/** "ru-RU" -> "ru"; null for a language without a translation. */
function matchLanguage(code) {
  const base = String(code || "").toLowerCase().split(/[-_]/)[0];
  return LANGUAGES.includes(base) ? base : null;
}

function translate(language, key, values = {}) {
  const text = LOCALES[language]?.[key] ?? LOCALES[DEFAULT_LANGUAGE][key] ?? key;
  return text.replace(/\{\{(\w+)\}\}/g, (match, name) =>
    values[name] === undefined ? match : String(values[name]),
  );
}

module.exports = { LOCALES, LANGUAGES, DEFAULT_LANGUAGE, matchLanguage, translate };
