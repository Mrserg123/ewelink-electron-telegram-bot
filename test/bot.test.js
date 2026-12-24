const test = require("node:test");
const assert = require("node:assert/strict");
const { createAccess } = require("../src/access");
const { createBot } = require("../src/bot");
const { EwelinkError } = require("../src/ewelinkApi");

const OWNER = { id: 7, language_code: "en" };
const STRANGER = { id: 8, language_code: "ru" };

const DEVICES = [
  { deviceid: "a1", name: "Lamp_1 <x>", online: true, params: { switch: "off" } },
  {
    deviceid: "b2",
    name: "Strip",
    online: true,
    tags: { ck_channel_name: { 1: "Fan" } },
    params: { switches: [{ outlet: 0, switch: "on" }, { outlet: 1, switch: "off" }] },
  },
  { deviceid: "c3", name: "Kettle", online: false, params: { switch: "on", power: "100" } },
];

function setup({ language = "en", link = { chatId: 7 }, api = {} } = {}) {
  const sent = [];
  const commands = [];
  const settings = { language, price: 2, currency: "EUR" };
  const { bot, notify } = createBot({
    token: "1:x",
    name: "Home",
    settings,
    log: () => {},
    access: createAccess({ link }),
    api: {
      getThings: async () => DEVICES.map((itemData) => ({ itemType: 1, itemData })),
      getDeviceParams: async () => ({ dayKwh: 150, monthKwh: 1000 }),
      setDeviceParams: async (id, params) => commands.push([id, params]),
      setManyDevicesParams: async (list) => {
        commands.push(...list);
        return new Set(["a1"]);
      },
      ...api,
    },
  });
  bot.botInfo = { id: 1, is_bot: true, username: "home_bot" };
  // Every ctx has its own client, all of them inherit this method
  const client = Object.getPrototypeOf(Object.getPrototypeOf(bot.telegram));
  client.callApi = async (method, payload) => {
    sent.push({ method, ...payload });
    return {};
  };

  const chatOf = (from) => ({ id: from.id, type: "private" });
  let id = 0;
  const say = async (text, from = OWNER) => {
    sent.length = 0;
    await bot.handleUpdate({
      update_id: ++id,
      message: {
        message_id: id,
        from,
        chat: chatOf(from),
        text,
        entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }],
      },
    });
    return sent.filter((m) => m.method === "sendMessage").map((m) => m.text).join("\n");
  };
  const press = async (data, from = OWNER) => {
    sent.length = 0;
    await bot.handleUpdate({
      update_id: ++id,
      callback_query: { id: "1", from, data, message: { message_id: 1, chat: chatOf(from) } },
    });
    return sent.find((m) => m.method === "answerCallbackQuery");
  };
  return { say, press, sent, commands, settings, notify };
}

test("strangers can neither see nor control the home", async () => {
  const { say, press, commands, sent, notify } = setup({ language: null });
  for (const text of ["/start", "/devices", "/on a1", "/energy"]) {
    assert.match(await say(text, STRANGER), /личный бот/);
  }
  assert.equal((await press("on_a1", STRANGER)).show_alert, true);
  assert.deepEqual(commands, []);

  sent.length = 0;
  await notify("text");
  assert.equal(sent[0].chat_id, OWNER.id, "a stranger's /start must not move the notifications");
});

test("an unlinked bot obeys the first person only", async () => {
  const { say } = setup({ link: {} });
  assert.match(await say("/start"), /Welcome to Home/);
  assert.match(await say("/start", STRANGER), /private bot/);
});

test("/devices escapes names and shows channels", async () => {
  const { say, sent } = setup();
  const text = await say("/devices");
  assert.match(text, /<b>Lamp_1 &lt;x&gt;<\/b>/);
  assert.match(text, /Fan: 💤 off/);
  const rows = sent.at(-1).reply_markup.inline_keyboard;
  assert.deepEqual(rows.map(([on]) => on.callback_data), ["on_a1", "on_b2_0", "on_b2_1"]);
});

test("switching by command and by button", async () => {
  const { say, press, commands } = setup();
  assert.equal(await say("/on a1"), "⚡ Lamp_1 <x>: on");
  assert.equal((await press("on_b2_1")).text, "⚡ Strip (Fan): on");
  assert.deepEqual(commands, [
    ["a1", { switch: "on" }],
    ["b2", { switches: [{ switch: "on", outlet: 0 }, { switch: "on", outlet: 1 }] }],
  ]);
  assert.match(await say("/on b2 5"), /no channel 5/);
  assert.match(await say("/on b2 x"), /no channel x/);
  assert.match(await say("/on zz"), /zz was not found/);
  assert.match(await say("/on"), /\/on 10001abcde/);
  assert.match(await say("/off c3"), /Kettle: offline/);
  assert.equal(commands.length, 2);
});

test("a refusal of eWeLink is not reported as success", async () => {
  const setDeviceParams = async () => {
    throw new EwelinkError("expired", { kind: "auth" });
  };
  const { say, press } = setup({ api: { setDeviceParams } });
  assert.match(await say("/on a1"), /session has expired/);
  const answer = await press("off_a1");
  assert.match(answer.text, /session has expired/);
  assert.equal(answer.show_alert, true);
});

test("/alloff asks first and names what did not turn off", async () => {
  const { say, press, sent, commands } = setup();
  await say("/alloff");
  assert.deepEqual(commands, []);
  await press("alloff_no");
  assert.deepEqual(commands, []);
  await press("alloff_yes");
  assert.deepEqual(commands.map((c) => c.id), ["a1", "b2"]);
  assert.equal(sent.at(-1).text, "⚠️ Turned off: 1 of 3. Offline or not responding: Strip, Kettle");
});

test("/energy shows consumption and cost", async () => {
  const { say } = setup();
  const text = await say("/energy");
  assert.match(text, /Today: 1\.5 kWh \(≈ 3\.00 EUR\)/);
  assert.match(text, /This month: 10 kWh \(≈ 20\.00 EUR\)/);
});

test("the language of the app wins over Telegram's", async () => {
  const { say, settings } = setup({ language: "uk" });
  assert.match(await say("/help"), /Команди/);
  settings.language = null;
  assert.match(await say("/help", { ...OWNER, language_code: "pl" }), /Polecenia/);
  assert.match(await say("/help", { ...OWNER, language_code: "de" }), /Commands/);
});

test("notifications go to the owner as HTML", async () => {
  const { notify, sent } = setup();
  await notify("🚨 Device *lamp_1*: on", 999);
  assert.equal(sent[0].chat_id, 7);
  assert.equal(sent[0].text, "🚨 Device <b>lamp_1</b>: on");
});
