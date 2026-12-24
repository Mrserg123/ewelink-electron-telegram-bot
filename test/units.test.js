const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createAccess, findLink } = require("../src/access");
const { buildSwitchParams, isDeviceOn, isMultiChannel, toSwitchableDevices } = require("../src/devices");
const { getConsumption, getPowerStatus, normalizeValue, parseDailyKwh } = require("../src/energy");
const { createEwelinkApi } = require("../src/ewelinkApi");
const { LOCALES, matchLanguage, translate } = require("../src/i18n");
const { MAX_KEYBOARD_ROWS, MAX_MESSAGE_LENGTH, notificationToHtml, paginate } = require("../src/text");

const placeholders = (text) => (text.match(/\{\{\w+\}\}/g) || []).sort();
const tags = (text) => (text.match(/<[^>]+>/g) || []).sort();

test("every language has the same keys, placeholders and tags", () => {
  for (const [language, texts] of Object.entries(LOCALES)) {
    assert.deepEqual(Object.keys(texts), Object.keys(LOCALES.en), language);
    for (const [key, text] of Object.entries(texts)) {
      assert.ok(text.trim(), `${language}.${key}`);
      assert.deepEqual(placeholders(text), placeholders(LOCALES.en[key]), `${language}.${key}`);
      assert.deepEqual(tags(text), tags(LOCALES.en[key]), `${language}.${key}`);
    }
  }
});

test("menu descriptions and toasts fit Telegram limits", () => {
  for (const texts of Object.values(LOCALES)) {
    Object.keys(texts)
      .filter((key) => key.startsWith("command_"))
      .forEach((key) => assert.ok(texts[key].length <= 256));
    assert.ok(texts.access_denied.length <= 200, texts.access_denied);
    assert.ok(texts.stale.length <= 195, texts.stale);
  }
});

test("language codes and missing values", () => {
  assert.equal(matchLanguage("ru-RU"), "ru");
  assert.equal(matchLanguage("de"), null);
  assert.equal(matchLanguage(undefined), null);
  assert.equal(translate("pl", "channel", { number: 2 }), "Kan. 2");
});

test("notifications keep any device name", () => {
  assert.equal(
    notificationToHtml("🚨 Device *lamp_1 <b> [x] *a**: on"),
    "🚨 Device <b>lamp_1 &lt;b&gt; [x] *a*</b>: on",
  );
  assert.equal(notificationToHtml("no name"), "no name");
});

test("long lists are split within the limits and lose nothing", () => {
  const items = Array.from({ length: 80 }, (_, i) => ({ text: `${i}:${"x".repeat(100)}`, rows: [[i]] }));
  const pages = paginate("title", items);
  assert.ok(pages.length > 1);
  pages.forEach((page) => {
    assert.ok(page.text.length <= MAX_MESSAGE_LENGTH);
    assert.ok(page.rows.length <= MAX_KEYBOARD_ROWS);
  });
  assert.deepEqual(pages.flatMap((page) => page.rows).map(([i]) => i), items.map((_, i) => i));
});

const multi = {
  deviceid: "m",
  params: { switches: [{ outlet: 0, switch: "on" }, { outlet: 1, switch: "off" }] },
};

test("device state and commands", () => {
  const micro = { extra: { uiid: 77 }, params: multi.params };
  assert.equal(isMultiChannel(multi), true);
  assert.equal(isMultiChannel(micro), false);
  assert.equal(isDeviceOn(micro), true);
  assert.equal(isDeviceOn({ params: { state: "on" } }), true);
  assert.deepEqual(buildSwitchParams(multi, "on", 1), {
    switches: [{ outlet: 0, switch: "on" }, { outlet: 1, switch: "on" }],
  });
  assert.deepEqual(buildSwitchParams({ params: { switch: "on" } }, "off"), { switch: "off" });
  assert.deepEqual(buildSwitchParams({ params: { state: "on" } }, "off"), { state: "off" });
});

test("groups and sensors are not switches", () => {
  const list = [
    { itemType: 1, itemData: { deviceid: "a", params: { switch: "on" } } },
    { itemType: 3, itemData: { id: "g", params: { switch: "on" } } },
    { itemType: 1, itemData: { deviceid: "s", params: { temperature: 20 } } },
  ];
  assert.deepEqual(toSwitchableDevices(list).map((d) => d.deviceid), ["a"]);
});

test("power values", () => {
  assert.equal(normalizeValue("22290", "voltage"), 222.9);
  assert.equal(normalizeValue("222.90", "voltage"), 222.9);
  assert.equal(normalizeValue(600, "current"), 6);
  assert.equal(normalizeValue(undefined, "power"), null);
  const params = { voltage: "230.00", current: "6.00", power: "1380.00" };
  assert.deepEqual(getPowerStatus(params, true), { voltage: 230, current: 6, power: 1380 });
  assert.deepEqual(getPowerStatus(params, false), { voltage: 230, current: 0, power: 0 });

  const power = (values) => getPowerStatus(values, true).power;
  assert.equal(power({ voltage: 23000, current: 6, power: 1387 }), 13.87, "integers x100");
  assert.equal(power({ voltage: "230", current: "6.00", power: "1387" }), 1387, "whole watts");
  assert.equal(power({ voltage: "230.00", current: "0.00", power: "1387.00" }), 0, "old value");
  assert.equal(power({ voltage: "230", current: "0.06", power: "1387" }), 13.87, "text x100");
  assert.equal(power({ power: 1387 }), 13.87);
  assert.equal(power({ power: "1387" }), 1387);
});

test("consumption history: 3 bytes a day, today first", () => {
  // 1.23, 2.50, 10.09 kWh
  const raw = "010203" + "020500" + "0a0009";
  assert.deepEqual(parseDailyKwh(raw), [1.23, 2.5, 10.09]);
  assert.deepEqual(getConsumption({ hundredDaysKwhData: raw }, new Date(2026, 11, 2)), {
    today: 1.23,
    month: 3.73, // the third day belongs to November
  });
  assert.deepEqual(getConsumption({ dayKwh: 123, monthKwh: 4567 }), { today: 1.23, month: 45.67 });
  assert.deepEqual(getConsumption({}), { today: null, month: null });
  assert.deepEqual(parseDailyKwh("get"), []);
});

test("access: the first person becomes the owner", () => {
  const links = [];
  const access = createAccess({ link: { chatId: "", userId: "" }, onChange: (l) => links.push(l) });
  const owner = { from: { id: 7 }, chat: { id: 7 } };
  const stranger = { from: { id: 8 }, chat: { id: 8 } };
  assert.equal(access.isLinked(), false);
  access.linkTo(owner);
  assert.equal(access.isAllowed(owner), true);
  assert.equal(access.isAllowed(stranger), false);
  access.linkTo({ from: { id: 7 }, chat: { id: -100 } });
  assert.equal(access.isAllowed(owner), true, "the owner keeps the private chat");
  assert.equal(access.isAllowed({ from: { id: 8 }, chat: { id: -100 } }), true, "group member");
  assert.equal(access.isAllowed(stranger), false);
  assert.deepEqual(links.at(-1), { chatId: -100, userId: 7 });
});

test("access: where the owner comes from", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const file = path.join(dir, "owner.json");
  const appSettingsFile = path.join(dir, "config.json");
  const find = (appLink = null) => findLink({ appLink, appSettingsFile, file, token: "1:x" });
  const saveApp = (botConfig) =>
    fs.writeFileSync(appSettingsFile, JSON.stringify({ botConfig: { token: "1:x", ...botConfig } }));

  assert.equal(find(), null);
  saveApp({ chatId: 7 });
  assert.equal(createAccess({ link: find() }).isAllowed({ from: { id: 7 } }), true, "app 0.2.9");

  // The owner moved the notifications to a group; app 0.2.9 saves only the chat
  createAccess({ file, link: { chatId: 7 } }).linkTo({ from: { id: 7 }, chat: { id: -100 } });
  saveApp({ chatId: -100 });
  assert.deepEqual(find(), { chatId: -100, userId: 7 });
  assert.deepEqual(find({ chatId: "-100", userId: "" }), { chatId: -100, userId: 7 }, "updated app");

  // Created again: nobody is the owner, whatever the bot's file says
  saveApp({});
  assert.equal(createAccess({ link: find() }).isLinked(), false);
  assert.equal(createAccess({ link: find({ chatId: "", userId: "" }) }).isLinked(), false);

  // Settings of the app are not readable
  fs.writeFileSync(appSettingsFile, "?");
  const access = createAccess({ link: find() });
  assert.equal(access.getChatId(), -100);
  access.adoptChat(8);
  assert.equal(access.getChatId(), -100);
});

const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test("api: pages, region change, new session and errors", async () => {
  const calls = [];
  const replies = [];
  const fetch = async (url, options) => {
    calls.push({ url: String(url), headers: options.headers, body: options.body });
    return replies.shift();
  };
  const api = createEwelinkApi({ at: "t1", region: "eu", appId: "" }, { fetch, interval: 0 });
  const thing = (index) => ({ index, itemData: { deviceid: `d${index}` } });

  replies.push(
    reply({ error: 10004, data: { region: "us" } }),
    reply({ error: 0, data: { thingList: [thing(1), thing(2)], total: 3 } }),
    reply({ error: 0, data: { thingList: [thing(2), thing(3)], total: 3 } }),
  );
  assert.equal((await api.getThings()).length, 3);
  assert.match(calls[1].url, /^https:\/\/us-apia/);
  assert.match(calls[2].url, /beginIndex=2/);

  api.setCredentials({ at: "t2", region: "us", appId: "custom" });
  replies.push(reply({ error: 0, data: {} }));
  await api.setDeviceParams("d1", { switch: "on" });
  assert.equal(calls.at(-1).headers.Authorization, "Bearer t2");
  assert.equal(calls.at(-1).headers["X-CK-Appid"], "custom");

  for (const [body, status, kind] of [
    [{ error: 402 }, 200, "auth"],
    [{ error: 401 }, 401, "auth"],
    [null, 403, "quota"],
    [{ error: 4002, msg: "x" }, 200, "offline"],
    [{ error: 500 }, 200, "api"],
  ]) {
    replies.push(reply(body, status));
    await assert.rejects(api.setDeviceParams("d1", {}), { kind });
  }
});
