/** Texts and buttons of the bot's replies. Every reply is sent as HTML. */
const {
  getChannelName,
  getDeviceName,
  isDeviceOn,
  isMultiChannel,
} = require("./devices");
const { getConsumption, getPowerStatus } = require("./energy");
const { escapeHtml } = require("./text");

const CONTROL_USAGE = [
  ["on", "help_on"],
  ["off", "help_off"],
];
const MENU_COMMANDS = ["devices", "status", "energy", "alloff", "help"];

/** @param {(key: string, values?: Object) => string} t */
function createViews(t) {
  const switchText = (isOn) => (isOn ? `⚡ ${t("on")}` : `💤 ${t("off")}`);

  const channelName = (device, outlet) =>
    getChannelName(device, outlet) || t("channel", { number: outlet + 1 });

  /** "Kitchen" or "Kitchen (Lamp)" */
  const targetName = (device, outlet = null) =>
    outlet === null
      ? getDeviceName(device)
      : `${getDeviceName(device)} (${channelName(device, outlet)})`;

  const menu = () =>
    MENU_COMMANDS.map((command) => ({ command, description: t(`command_${command}`) }));

  function commandList() {
    const lines = menu().map(({ command, description }) => `/${command} — ${description}`);
    const usage = CONTROL_USAGE.map(([command, key]) => `/${command} <code>ID</code> — ${t(key)}`);
    return [`📋 <b>${t("commands")}</b>`, ...lines, ...usage, "", t("help_channel")].join("\n");
  }

  const welcome = (botName) =>
    [`👋 <b>${t("welcome", { name: escapeHtml(botName) })}</b>`, "", t("intro"), "", commandList()].join(
      "\n",
    );

  function deviceBlock(device, index) {
    const lines = [
      `${index + 1}. ${device.online ? "🟢" : "🔴"} <b>${escapeHtml(getDeviceName(device))}</b>`,
      `<code>${escapeHtml(device.deviceid)}</code>`,
    ];

    if (!device.online) {
      lines.push(`  ${t("offline")}`);
      return lines.join("\n");
    }

    if (isMultiChannel(device)) {
      device.params.switches.forEach((s) => {
        lines.push(`  ${escapeHtml(channelName(device, s.outlet))}: ${switchText(s.switch === "on")}`);
      });
    } else {
      lines.push(`  ${switchText(isDeviceOn(device))}`);
    }

    const { power } = getPowerStatus(device.params, isDeviceOn(device));
    if (power !== null) lines.push(`  🔌 ${t("power")}: ${power} ${t("unit_w")}`);
    return lines.join("\n");
  }

  function deviceButtons(device) {
    if (!device.online) return [];
    const row = (outlet, suffix = "") =>
      ["on", "off"].map((state) => ({
        text: `${state === "on" ? "⚡" : "💤"} ${targetName(device, outlet)}: ${t(state)}`,
        callback_data: `${state}_${device.deviceid}${suffix}`,
      }));
    return isMultiChannel(device)
      ? device.params.switches.map((s) => row(s.outlet, `_${s.outlet}`))
      : [row(null)];
  }

  function energyBlock(device, { price, currency }) {
    const isOn = isDeviceOn(device);
    const { power, voltage, current } = getPowerStatus(device.params, isOn && device.online);
    const consumption = getConsumption(device.params);

    const measure = (value, unit) => (value === null ? "—" : `${value} ${t(unit)}`);
    const kwh = (value) => {
      if (value === null) return t("no_data");
      const cost = price > 0 ? ` (≈ ${(value * price).toFixed(2)} ${escapeHtml(currency)})` : "";
      return `${value} ${t("unit_kwh")}${cost}`;
    };

    const state = device.online ? switchText(isOn) : `🔴 ${t("offline")}`;
    return [
      `<b>${escapeHtml(getDeviceName(device))}</b> — ${state}`,
      `${t("power")}: ${measure(power, "unit_w")}`,
      `${t("voltage")}: ${measure(voltage, "unit_v")} | ${t("current")}: ${measure(current, "unit_a")}`,
      `${t("today")}: ${kwh(consumption.today)}`,
      `${t("this_month")}: ${kwh(consumption.month)}`,
    ].join("\n");
  }

  const energyTitle = ({ price, currency }) =>
    [
      `📊 <b>${t("energy_title")}</b>`,
      price > 0
        ? t("price", { price, currency: escapeHtml(currency) })
        : t("price_not_set"),
    ].join("\n");

  /** Plain text: also used in button replies, where markup is not supported. */
  function errorText(error) {
    const known = { auth: "error_auth", quota: "error_quota", offline: "error_offline" }[error.kind];
    if (known) return `❌ ${t(known)}`;
    const key = error.kind === "network" ? "error_network" : "error_api";
    return `❌ ${t(key, { error: error.message })}`;
  }

  const allOffConfirm = () => ({
    text: `⭕ ${t("alloff_confirm")}`,
    rows: [
      [
        { text: t("alloff_yes"), callback_data: "alloff_yes" },
        { text: t("cancel"), callback_data: "alloff_no" },
      ],
    ],
  });

  function allOffResult(total, notTurnedOff) {
    if (total === 0) return t("no_devices");
    if (notTurnedOff.length === 0) return `✅ ${t("alloff_done")}`;
    return `⚠️ ${t("alloff_partial", {
      done: total - notTurnedOff.length,
      total,
      names: notTurnedOff.map(getDeviceName).join(", "),
    })}`;
  }

  return {
    menu,
    commandList,
    welcome,
    targetName,
    deviceBlock,
    deviceButtons,
    energyTitle,
    energyBlock,
    errorText,
    allOffConfirm,
    allOffResult,
  };
}

module.exports = { createViews };
