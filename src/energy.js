/**
 * Power and consumption figures.
 * Mirrors src/helpers/api/powerMonitoring.js of the desktop app, so that both show
 * the same numbers: keep them in step.
 */
const { getUiid } = require("./devices");

const POWER_MONITORING_UIIDS = [5, 32, 126, 130, 165, 181, 182, 190, 195, 1256];

const HISTORY_FIELDS = [
  "hundredDaysKwhData",
  "monthKwhData",
  "hundredDaysKwh",
  "kwhHistories",
];

const ENERGY_STATUS_FIELDS = [
  ...HISTORY_FIELDS,
  "dayKwh",
  "monthKwh",
  "power",
  "voltage",
  "current",
  "switch",
  "switches",
];

const MARKER_FIELDS = ["power", "voltage", "current", "dayKwh", "monthKwh", ...HISTORY_FIELDS];

function hasPowerMonitoring(device) {
  const params = device?.params || {};
  return (
    POWER_MONITORING_UIIDS.includes(getUiid(device)) ||
    MARKER_FIELDS.some((field) => params[field] !== undefined)
  );
}

const round = (value) => Math.round(value * 100) / 100;

/**
 * Devices send strings with ready values ("222.90"), some without decimals
 * ("1387" W), or numbers x100 (22290 is 222.90 V, 1387 is 13.87 W).
 * @returns {number|null} null when the device did not report the value
 */
function normalizeValue(raw, type) {
  if (raw === undefined || raw === null || raw === "") return null;
  const text = String(raw).trim();
  const value = parseFloat(text);
  if (Number.isNaN(value)) return null;

  let isScaled = false;
  if (!text.includes(".")) {
    if (type === "voltage") isScaled = value > 500;
    else if (type === "current") isScaled = true;
    else isScaled = typeof raw === "number";
  }
  return round(isScaled ? value / 100 : value);
}

/**
 * The cloud keeps the power of a device that is already off or idle, and its format
 * is ambiguous, so the power is checked against voltage x current.
 */
function getPowerStatus(params, isOn) {
  const voltage = normalizeValue(params.voltage, "voltage");
  const current = normalizeValue(params.current, "current");
  let power = normalizeValue(params.power, "power");

  if (!isOn) {
    return {
      voltage,
      current: current === null ? null : 0,
      power: power === null ? null : 0,
    };
  }

  if (power > 0 && voltage > 0 && current !== null) {
    const expected = voltage * current;
    const isPlausible = (watts) => watts <= expected * 2.5 && expected <= watts * 2.5;
    if (!isPlausible(power)) {
      // The same number in the other format, or else a value from the past
      const raw = parseFloat(params.power);
      const formats = String(params.power).includes(".") ? [] : [raw, raw / 100];
      power = round(formats.find(isPlausible) ?? expected);
    }
  }
  return { voltage, current, power };
}

/** Daily consumption in kWh, today first. */
function parseDailyKwh(raw) {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => {
        const value = typeof item === "number" ? item : parseFloat(item?.kwh || item?.val || "0");
        return round(value > 100 ? value / 100 : value) || 0;
      })
      .reverse();
  }
  if (typeof raw !== "string" || !/^([0-9a-f]{2})+$/i.test(raw)) return [];

  const readByte = (index) => parseInt(raw.substring(index, index + 2), 16);
  const days = [];

  // 3 bytes a day: whole kWh, tenths, hundredths
  if (raw.length >= 6) {
    for (let i = 0; i + 6 <= raw.length && days.length < 100; i += 6) {
      days.push(round(readByte(i) + readByte(i + 2) / 10 + readByte(i + 4) / 100));
    }
    return days;
  }

  const value = parseInt(raw, 16);
  return [round(raw.length === 4 && value > 10000 ? value / 1000 : value / 100)];
}

/** @returns {{today: number|null, month: number|null}} kWh; null when there is no data */
function getConsumption(params, now = new Date()) {
  const field = HISTORY_FIELDS.find((name) => params[name]?.length > 0);
  const days = field ? parseDailyKwh(params[field]) : [];

  const fromTotal = (raw) => {
    const value = parseFloat(raw);
    return Number.isNaN(value) ? null : round(value / 100);
  };
  const thisMonth = days.slice(0, now.getDate());

  return {
    today: fromTotal(params.dayKwh) ?? days[0] ?? null,
    month:
      fromTotal(params.monthKwh) ??
      (days.length > 0 ? round(thisMonth.reduce((sum, kwh) => sum + kwh, 0)) : null),
  };
}

module.exports = {
  ENERGY_STATUS_FIELDS,
  hasPowerMonitoring,
  normalizeValue,
  getPowerStatus,
  parseDailyKwh,
  getConsumption,
};
