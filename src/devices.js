/**
 * What a device can do and its switch state.
 * Mirrors src/helpers/devices/deviceState.js of the desktop app: keep them in step.
 */

// Devices that report several `switches` but physically have one channel
const SINGLE_CHANNEL_UIIDS = [1, 6, 14, 77, 1009];

const getUiid = (device) => device?.extra?.uiid || device?.uiid;

/** Turns the reply of GET /v2/device/thing into devices, without groups (itemType 3). */
function toSwitchableDevices(thingList) {
  return thingList
    .filter((item) => item?.itemData && item.itemType !== 3)
    .map((item) => item.itemData)
    .filter((device) => device.deviceid && isSwitchable(device));
}

function isSwitchable({ params }) {
  if (!params) return false;
  return (
    params.switch !== undefined ||
    (Array.isArray(params.switches) && params.switches.length > 0) ||
    params.state !== undefined
  );
}

function isMultiChannel(device) {
  return (
    Array.isArray(device?.params?.switches) &&
    device.params.switches.length > 1 &&
    !SINGLE_CHANNEL_UIIDS.includes(getUiid(device)) &&
    device.isSupportChannelSplit !== false
  );
}

function isDeviceOn(device) {
  const params = device?.params || {};
  if (isMultiChannel(device)) return params.switches.some((s) => s.switch === "on");
  if (Array.isArray(params.switches) && params.switches.length > 0) {
    return params.switches[0].switch === "on";
  }
  if (params.switch !== undefined) return params.switch === "on";
  return params.state === "on";
}

const hasOutlet = (device, outlet) =>
  isMultiChannel(device) && device.params.switches.some((s) => s.outlet === outlet);

/**
 * The command that switches a device. Like the app, it carries every channel.
 * @param {"on"|"off"} state
 * @param {number|null} [outlet] - channel index from 0, or null for the whole device
 */
function buildSwitchParams(device, state, outlet = null) {
  const { params } = device;
  if (Array.isArray(params.switches) && params.switches.length > 0) {
    return {
      switches: params.switches.map((s) => ({
        switch: outlet === null || s.outlet === outlet ? state : s.switch,
        outlet: s.outlet,
      })),
    };
  }
  if (params.switch === undefined && params.state !== undefined) return { state };
  return { switch: state };
}

/** The channel name given in the eWeLink app, or null. */
const getChannelName = (device, outlet) =>
  device.tags?.ck_channel_name?.[String(outlet)] || null;

const getDeviceName = (device) => device.name || device.deviceid;

module.exports = {
  getUiid,
  toSwitchableDevices,
  isMultiChannel,
  isDeviceOn,
  hasOutlet,
  buildSwitchParams,
  getChannelName,
  getDeviceName,
};
