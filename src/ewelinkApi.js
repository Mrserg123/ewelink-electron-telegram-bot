/**
 * eWeLink API v2 client. The app signs in and passes the session here; the bot
 * never asks for a password and never renews the token itself.
 */
const DEFAULT_APP_ID = "Uw83EKZFxdif7XFXEsrpduz5YyjP7nTl";

const REQUEST_TIMEOUT = 15000;
const MIN_INTERVAL = 500; // the API limit between calls from one IP
const THINGS_PER_PAGE = 30;
const THINGS_PER_BATCH = 10;
const BATCH_REPLY_TIMEOUT = 8000; // ms, the longest the API allows

const ERROR_KINDS = {
  401: "auth", // token rejected, e.g. signed in elsewhere
  402: "auth", // token expired
  403: "quota",
  412: "quota",
  4002: "offline",
  30022: "offline",
};
const WRONG_REGION_CODES = [301, 10004];

class EwelinkError extends Error {
  constructor(message, { kind = "api", code } = {}) {
    super(message);
    this.name = "EwelinkError";
    this.kind = kind;
    this.code = code;
  }
}

const getApiBase = (region) =>
  region === "cn" ? "https://cn-apia.coolkit.cn" : `https://${region}-apia.coolkit.cc`;

const createNonce = () => Math.random().toString(36).slice(2, 10).padEnd(8, "0");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createEwelinkApi(credentials, { fetch = globalThis.fetch, interval = MIN_INTERVAL } = {}) {
  let session = {};
  let queue = Promise.resolve();

  function setCredentials({ at, region, appId }) {
    session = { at, region: region || "eu", appId: appId || DEFAULT_APP_ID };
  }

  function waitForSlot() {
    const slot = queue;
    queue = queue.then(() => delay(interval));
    return slot;
  }

  async function request(method, path, { query, body, followRegion = true } = {}) {
    await waitForSlot();
    // Read after the wait: the app may have renewed the session meanwhile
    const { at, region, appId } = session;

    const url = new URL(path, getApiBase(region));
    Object.entries(query || {}).forEach(([key, value]) => url.searchParams.set(key, value));

    let response;
    let reply;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${at}`,
          "Content-Type": "application/json",
          "X-CK-Appid": appId,
          "X-CK-Nonce": createNonce(),
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT),
      });
      reply = await response.json().catch(() => null);
    } catch (error) {
      throw new EwelinkError(error.cause?.message || error.message, { kind: "network" });
    }

    const newRegion = reply?.data?.region || reply?.region;
    if (
      followRegion &&
      WRONG_REGION_CODES.includes(reply?.error) &&
      newRegion &&
      newRegion !== region
    ) {
      session = { ...session, region: newRegion };
      return request(method, path, { query, body, followRegion: false });
    }

    const code = reply?.error || (response.ok ? 0 : response.status);
    if (code || !reply) {
      throw new EwelinkError(reply?.msg || `HTTP ${response.status}`, {
        kind: ERROR_KINDS[code] || "api",
        code: code || response.status,
      });
    }
    return reply.data || {};
  }

  /** All things of the current home, 30 per page: a longer reply may time out. */
  async function getThings() {
    const things = new Map();
    let beginIndex;

    for (;;) {
      const query = { num: THINGS_PER_PAGE };
      if (beginIndex !== undefined) query.beginIndex = beginIndex;
      const { thingList: page = [], total = page.length } = await request(
        "GET",
        "/v2/device/thing",
        { query },
      );

      const sizeBefore = things.size;
      page.forEach((item) => things.set(item.itemData?.deviceid || item.itemData?.id, item));
      // `total` also counts devices that this App ID may not see
      if (things.size >= total || things.size === sizeBefore) break;

      const lastIndex = Math.max(...page.map((item) => item.index));
      if (!Number.isFinite(lastIndex)) break;
      // Things may share an index, so the next page starts from it, not after it
      beginIndex = lastIndex === beginIndex ? lastIndex + 1 : lastIndex;
    }
    return [...things.values()];
  }

  async function getDeviceParams(id, fields) {
    const { params } = await request("GET", "/v2/device/thing/status", {
      query: { type: 1, id, params: fields.join("|") },
    });
    return params || {};
  }

  const setDeviceParams = (id, params) =>
    request("POST", "/v2/device/thing/status", { body: { type: 1, id, params } });

  /**
   * @param {Array<{id: string, params: Object}>} commands
   * @returns {Promise<Set<string>>} IDs of the devices that obeyed
   */
  async function setManyDevicesParams(commands) {
    const obeyed = new Set();
    let firstError = null;

    for (let i = 0; i < commands.length; i += THINGS_PER_BATCH) {
      const thingList = commands
        .slice(i, i + THINGS_PER_BATCH)
        .map(({ id, params }) => ({ type: 1, id, params }));
      try {
        const { respList = [] } = await request("POST", "/v2/device/thing/batch-status", {
          // Without a timeout the API answers at once and hides device errors
          body: { thingList, timeout: BATCH_REPLY_TIMEOUT },
        });
        respList.filter(({ error }) => error === 0).forEach(({ id }) => obeyed.add(id));
      } catch (error) {
        firstError = firstError || error;
      }
    }
    // An expired session is a reason to tell, not "the devices did not respond"
    if (firstError && obeyed.size === 0) throw firstError;
    return obeyed;
  }

  setCredentials(credentials);
  return { setCredentials, getThings, getDeviceParams, setDeviceParams, setManyDevicesParams };
}

module.exports = { DEFAULT_APP_ID, EwelinkError, createEwelinkApi };
