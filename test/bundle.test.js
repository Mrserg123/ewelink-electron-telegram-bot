/** Runs the built file like the app does: fork(), environment and IPC. */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { fork } = require("node:child_process");

const BUNDLE = path.join(__dirname, "../dist/index.js");
const TOKEN = "123456789:AAEhfF0dsRtgstuvwxyz_ABCDEF1234567";

/** A stand-in for api.telegram.org and the eWeLink cloud. */
async function startServer({ updates = [], failures = {} } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const { pathname } = new URL(req.url, "http://x");
      const body = raw ? JSON.parse(raw) : {};
      const send = (status, value) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (pathname.startsWith("/v2/")) {
        calls.push({ method: pathname, body, at: req.headers.authorization });
        const thing = { index: 1, itemType: 1, itemData: { deviceid: "a1", name: "Lamp", online: true, params: { switch: "off" } } };
        return send(200, { error: 0, data: pathname === "/v2/device/thing" ? { thingList: [thing], total: 1 } : {} });
      }
      const method = pathname.split("/").pop();
      calls.push({ method, body });
      if (failures[method]?.length) {
        const code = failures[method].shift();
        return send(code, { ok: false, error_code: code, description: `error ${code}` });
      }
      if (method === "getMe") return send(200, { ok: true, result: { id: 1, is_bot: true, username: "home_bot" } });
      if (method === "getWebhookInfo") return send(200, { ok: true, result: { pending_update_count: 0 } });
      if (method === "getUpdates") {
        const next = updates.splice(0);
        if (next.length) return send(200, { ok: true, result: next });
        return setTimeout(() => send(200, { ok: true, result: [] }), 100);
      }
      return send(200, { ok: true, result: true });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, calls, port: server.address().port };
}

/** Sends every HTTPS call of the bot to the local server. */
const redirect = (port) => `
  const http = require("http"), https = require("https");
  https.request = (options, cb) =>
    http.request({ method: options.method, path: options.path, headers: options.headers, host: "127.0.0.1", port: ${port} }, cb);
  const { fetch } = globalThis;
  globalThis.fetch = (url, options) => fetch("http://127.0.0.1:${port}" + url.pathname + url.search, options);
`;

async function runBot(t, serverOptions, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bot-"));
  const file = path.join(dir, "bot-bundle.js");
  fs.copyFileSync(BUNDLE, file);
  const { server, calls, port } = await startServer(serverOptions);
  fs.writeFileSync(path.join(dir, "redirect.js"), redirect(port));

  const messages = [];
  const child = fork(file, [], {
    execArgv: ["-r", path.join(dir, "redirect.js")],
    execPath: process.env.BOT_TEST_RUNTIME || process.execPath,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", BOT_TOKEN: TOKEN, EWELINK_AT: "t1", EWELINK_APIKEY: "k", EWELINK_REGION: "eu", ...env },
    stdio: ["pipe", "pipe", "pipe", "ipc"],
  });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  child.on("message", (message) => messages.push(message));
  const exited = new Promise((resolve) => child.on("exit", resolve));
  t.after(async () => {
    child.kill();
    await exited;
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const until = async (check, what) => {
    for (let i = 0; i < 200; i += 1) {
      const found = check();
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`No ${what}: ${JSON.stringify(messages)} ${output}`);
  };
  return { child, calls, messages, exited, until, dir, getOutput: () => output };
}

const say = (text, id = 7) => ({
  update_id: Date.now(),
  message: {
    message_id: 1,
    from: { id, first_name: "A" },
    chat: { id, type: "private" },
    text,
    entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }],
  },
});

test("the current app: status, owner, control, notifications, new session", async (t) => {
  const updates = [say("/on a1")];
  const { child, calls, messages, exited, until, dir, getOutput } = await runBot(
    t,
    { updates },
    { BOT_CHAT_ID: "", BOT_USER_ID: "", BOT_LANGUAGE: "ru" },
  );
  await until(() => messages.find((m) => m.status === "running"), "running status");
  const link = await until(() => messages.find((m) => m.type === "chat_id"), "link");
  assert.deepEqual(link, { type: "chat_id", chatId: 7, userId: 7 });
  await until(() => calls.find((c) => c.method === "/v2/device/thing/status"), "switching");
  const answer = await until(() => calls.find((c) => c.method === "sendMessage"), "answer");
  assert.equal(answer.body.text, "⚡ Lamp: включено");
  assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith("owner")), []);

  child.send({ type: "notify", message: "🔌 Устройство *a_b* не в сети", chatId: 7 });
  await until(() => calls.find((c) => c.body.text?.includes("<b>a_b</b>")), "notification");

  child.send({ type: "credentials", at: "t2", region: "eu" });
  child.send({ type: "config", language: "pl", kwhPrice: 1, currency: "PLN" });
  await until(() => messages.find((m) => m.message?.includes("Ustawienia")), "new language");
  updates.push(say("/devices"));
  await until(() => calls.find((c) => c.at === "Bearer t2"), "request with the new session");
  assert.equal(getOutput(), "", "logs must not come twice");

  child.disconnect();
  assert.equal(await exited, 0);
});

test("app 0.2.9: the owner is kept next to the bot", async (t) => {
  const { messages, until, dir } = await runBot(t, { updates: [say("/start")] }, {});
  await until(() => messages.find((m) => m.type === "chat_id"), "link");
  assert.ok(fs.existsSync(path.join(dir, "owner-123456789.json")));
});

test("a rejected token stops the bot", async (t) => {
  const { messages, exited } = await runBot(t, { failures: { getMe: [401] } }, { BOT_LANGUAGE: "en" });
  assert.equal(await exited, 1);
  assert.equal(messages.at(-1).status, "stopped");
  assert.match(messages.at(-2).message, /rejected the bot token/);
  assert.ok(!JSON.stringify(messages).includes(TOKEN));
});

test("a lost connection and a busy token are retried", async (t) => {
  const { messages, calls, until } = await runBot(
    t,
    { failures: { getMe: [502], getUpdates: [409] }, updates: [say("/start")] },
    {},
  );
  await until(() => messages.find((m) => m.status === "running"), "running status");
  await until(() => calls.find((c) => c.method === "sendMessage"), "answer after the conflict").catch(
    // Two pauses of 5 s may take longer than one wait
    () => until(() => calls.find((c) => c.method === "sendMessage"), "answer after the conflict"),
  );
});
