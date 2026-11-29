// @ts-check

const { name } = require("./spoon.json");

const info = console.info.bind(console, `[${name}]`);
const warn = console.warn.bind(console, `[${name}]`);
const logError = console.error.bind(console, `[${name}]`);

/** @typedef {string | { image: string }} MenuIcon a title, or a macOS system image */
/** @typedef {"output" | "input"} Direction */
/** @typedef {{ uid: string, name: string }} KnownDevice */
/**
 * @typedef {object} Config the config file's content
 * @property {string[]} outputPriority
 * @property {string[]} inputPriority
 * @property {{ output: KnownDevice[], input: KnownDevice[] }} knownDevices
 */

/**
 * @typedef {object} Options
 * @property {string} [configPath]
 * @property {number} [notifyDelay]
 * @property {MenuIcon} [menuIcon]
 * @property {MenuIcon} [mutedIcon]
 * @property {"color" | "bw"} [iconPreset] sets both icons
 */
/**
 * @callback RunTask
 * @param {string} path
 * @param {string[]} args
 * @returns {Promise<{ stdout: string }>}
 */

/** @type {Direction[]} */
const DIRECTIONS = ["output", "input"];
const DEVICE_EVENTS = /** @type {const} */ (["dev+", "dev-"]);
const DEFAULT_EVENTS = /** @type {const} */ (["dOut", "dIn"]);
const VOLUME_EVENTS = /** @type {const} */ (["vmout", "mout"]);
const ICON_PRESETS = {
  color: { menuIcon: "🔊", mutedIcon: "🔇" },
  bw: {
    menuIcon: { image: "NSTouchBarAudioOutputVolumeLowTemplate" },
    mutedIcon: { image: "NSTouchBarAudioOutputVolumeOffTemplate" },
  },
};
// Bluetooth minor types that are audio devices, and the directions they have.
/** @type {Record<string, Direction[]>} */
const BT_AUDIO_TYPES = {
  Headphones: DIRECTIONS,
  Headset: DIRECTIONS,
  "Hands-free Device": DIRECTIONS,
  "Car audio": DIRECTIONS,
  Speaker: ["output"],
  Loudspeaker: ["output"],
  "Portable Audio": ["output"],
  "HiFi Audio": ["output"],
  Microphone: ["input"],
};
const MESSAGE_HANDLER = "AudioPilotEditor";
const SORTABLE_TAG = '<script src="vendor/Sortable.min.js"></script>';
const EDITOR_SIZE = { w: 480, h: 620 };

/** @type {Config} */
let config;
/** @type {Record<string, unknown>} what the file holds besides the config, kept as it was */
let extra = {};
/** Whether a Bluetooth scan is running. */
let scanningBluetooth = false;
/** What the menu bar item shows, to leave it alone while it is unchanged. */
let appliedIcon = "";
// An unparsable config file is only replaced when the editor saves.
let keepFile = false;
/** @type {HSMenuBarItem | null} */
let menu = null;
/** @type {HSAudioDevice | null} */
let watched = null;
/** @type {HSUIWindow | null} */
let editor = null;
/** @type {HSTimer | null} */
let notifyTimer = null;
/** @type {Partial<Record<Direction, string>>} */
let announced = {};
/** @type {Partial<Record<Direction, { uid: string, name: string }>>} */
let pending = {};

/** @param {string} path */
const readText = (path) => (hs.fs.exists(path) ? hs.fs.read(path, 0, 0) : null);

/** @param {string | null} text */
function parseObject(text) {
  try {
    const value = JSON.parse(text ?? "");
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

/** @param {unknown} value */
const list = (value) => (Array.isArray(value) ? [...value] : []);

/** @param {unknown} value */
const knownList = (value) =>
  list(value)
    .filter((entry) => entry?.uid)
    .map(({ uid, name }) => ({ uid, name: name ?? uid }));

/**
 * Whether the file's own values for the config's keys differ from the config,
 * which is them with what cannot be used taken out.
 * @param {Record<string, any> | null} raw
 * @param {Config} cleaned
 */
const differs = (raw, cleaned) =>
  /** @type {const} */ ([
    "outputPriority",
    "inputPriority",
    "knownDevices",
  ]).some((key) => JSON.stringify(raw?.[key]) !== JSON.stringify(cleaned[key]));

function loadConfig() {
  const path = AudioPilot.configPath;
  const raw = parseObject(readText(path));
  const { outputPriority, inputPriority, knownDevices, ...rest } = raw ?? {};
  extra = rest;
  config = {
    outputPriority: list(raw?.outputPriority),
    inputPriority: list(raw?.inputPriority),
    knownDevices: {
      output: knownList(raw?.knownDevices?.output),
      input: knownList(raw?.knownDevices?.input),
    },
  };
  const exists = hs.fs.exists(path);
  keepFile = !raw && exists;
  if (keepFile) {
    warn(
      `Config file at ${path} could not be parsed as JSON; leaving it untouched and using an empty config`,
    );
  } else if (!exists || differs(raw, config)) {
    saveConfig();
  }
  info(`Config loaded from ${path}`);
}

function saveConfig() {
  if (keepFile) return;
  const path = AudioPilot.configPath;
  const slash = path.lastIndexOf("/");
  if (slash > 0) hs.fs.mkdir(path.slice(0, slash));
  if (
    hs.fs.write(path, JSON.stringify({ ...extra, ...config }, null, 2), false)
  ) {
    info(`Config saved to ${path}`);
  } else {
    logError(`Failed to save config to ${path}`);
  }
}

/**
 * Adds a device, or refreshes its name. Returns true if anything changed.
 * @param {Direction} direction
 * @param {string} uid
 * @param {string} deviceName
 */
function remember(direction, uid, deviceName) {
  const known = config.knownDevices[direction];
  const entry = known.find((device) => device.uid === uid);
  if (entry?.name === deviceName) return false;
  if (entry) entry.name = deviceName;
  else known.push({ uid, name: deviceName });
  return true;
}

/** @returns {Record<Direction, Map<string, HSAudioDevice>>} connected devices by uid */
function scanDevices() {
  let changed = false;
  /**
   * @param {Direction} direction
   * @param {HSAudioDevice[]} devices
   */
  const scan = (direction, devices) =>
    new Map(
      devices.map((device) => {
        if (remember(direction, device.uid, device.name)) changed = true;
        return [device.uid, device];
      }),
    );
  const available = {
    output: scan("output", hs.audiodevice.allOutputDevices()),
    input: scan("input", hs.audiodevice.allInputDevices()),
  };
  if (changed) saveConfig();
  return available;
}

/** @param {Direction} direction */
const defaultDevice = (direction) =>
  direction === "output"
    ? hs.audiodevice.defaultOutputDevice()
    : hs.audiodevice.defaultInputDevice();

/**
 * @param {Direction} direction
 * @param {Record<Direction, Map<string, HSAudioDevice>>} connected
 */
function selectBestDevice(direction, connected) {
  const available = connected[direction];
  const uid = config[`${direction}Priority`].find((id) => available.has(id));
  const device = uid === undefined ? undefined : available.get(uid);
  if (uid === undefined || !device) {
    warn(`No priority ${direction} device available`);
    return;
  }
  if (defaultDevice(direction)?.uid !== uid) {
    if (direction === "output") device.setDefaultOutputDevice();
    else device.setDefaultInputDevice();
    info(`Switched ${direction} to: ${device.name}`);
  } else if (announced[direction] === uid) {
    return;
  } else {
    // macOS switched by itself, typically on connect: still worth announcing.
    info(`${direction} is now on best device: ${device.name}`);
  }
  bufferNotification(direction, uid, device.name);
}

/** @param {Record<Direction, Map<string, HSAudioDevice>>} [connected] */
function selectBestDevices(connected = scanDevices()) {
  for (const direction of DIRECTIONS) selectBestDevice(direction, connected);
}

/**
 * Changes within notifyDelay of each other are reported as one net change.
 * @param {Direction} direction
 * @param {string} uid
 * @param {string} deviceName
 */
function bufferNotification(direction, uid, deviceName) {
  pending[direction] = { uid, name: deviceName };
  notifyTimer?.stop();
  notifyTimer = null;
  if (AudioPilot.notifyDelay <= 0) flushNotification();
  else
    notifyTimer = hs.timer.doAfter(AudioPilot.notifyDelay, flushNotification);
}

function flushNotification() {
  notifyTimer = null;
  const lines = [];
  for (const direction of DIRECTIONS) {
    const change = pending[direction];
    if (!change || change.uid === announced[direction]) continue;
    lines.push(`${direction} → ${change.name}`);
    announced[direction] = change.uid;
  }
  pending = {};
  if (lines.length === 0) return;
  hs.notify
    .create({ title: name, body: lines.join("\n"), sound: false })
    ?.send();
}

// Not updateMenu itself: a listener is given the device.
function onDefaultChanged() {
  updateMenu();
}

function onDevicesChanged() {
  const connected = scanDevices();
  selectBestDevices(connected);
  // The connected set changed even if nothing had to be switched.
  updateMenu(connected);
}

/**
 * @param {MenuIcon} icon
 * @param {string} fallback the title if the icon is an image that cannot be loaded
 */
function applyIcon(icon, fallback) {
  if (!menu) return;
  const key = JSON.stringify(icon);
  if (key === appliedIcon) return;
  appliedIcon = key;
  if (typeof icon === "string") {
    menu.setIcon(null);
    menu.title = icon;
    return;
  }
  const image = HSImage.fromName(icon.image);
  if (!image) {
    logError(`Unknown menuIcon system image: ${icon.image}`);
    // An item with neither icon nor title cannot be seen, or clicked to fix it.
    menu.setIcon(null);
    menu.title = fallback;
    return;
  }
  image.size = new HSSize(18, 18);
  image.template = true;
  menu.setIcon(image);
  menu.title = "";
}

function refreshIcon() {
  const output = hs.audiodevice.defaultOutputDevice();
  const silent = output !== null && (output.muted || output.volume === 0);
  if (silent) applyIcon(AudioPilot.mutedIcon, ICON_PRESETS.color.mutedIcon);
  else applyIcon(AudioPilot.menuIcon, ICON_PRESETS.color.menuIcon);
}

/** @param {HSAudioDevice | null} device the output whose volume and mute to follow */
function watchOutput(device) {
  if (watched?.id === device?.id) return;
  const previous = watched;
  watched = device;
  try {
    for (const event of VOLUME_EVENTS) previous?.off(event, refreshIcon);
  } catch (error) {
    // The device may already be gone, and with it its listeners.
    warn(`Cannot stop watching ${previous?.name}: ${error}`);
  }
  if (!device) return;
  try {
    for (const event of VOLUME_EVENTS) device.on(event, refreshIcon);
  } catch (error) {
    warn(`Cannot watch the volume of ${device.name}: ${error}`);
  }
}

/**
 * @param {Direction} direction
 * @param {Map<string, HSAudioDevice>} available
 */
function priorityItems(direction, available) {
  const current = defaultDevice(direction)?.uid;
  const label = direction === "output" ? "Output" : "Input";
  const items = config[`${direction}Priority`].map((uid) => {
    const known = config.knownDevices[direction].find((d) => d.uid === uid);
    const prefix = uid === current ? "* " : "  ";
    const suffix = available.has(uid) ? "" : " (disconnected)";
    return {
      title: `${prefix}${known?.name ?? uid}${suffix}`,
      disabled: true,
    };
  });
  return [
    { title: `${label} Priority:`, disabled: true },
    ...items,
    { title: "-" },
  ];
}

/** @param {Record<Direction, Map<string, HSAudioDevice>>} [connected] */
function updateMenu(connected) {
  if (!menu) return;
  watchOutput(hs.audiodevice.defaultOutputDevice());
  const available = connected ?? scanDevices();
  const current = (/** @type {Direction} */ direction) =>
    defaultDevice(direction)?.name ?? "Unknown";
  refreshIcon();
  menu.setMenu([
    { title: `Output: ${current("output")}`, disabled: true },
    { title: `Input:  ${current("input")}`, disabled: true },
    { title: "-" },
    ...priorityItems("output", available.output),
    ...priorityItems("input", available.input),
    {
      title: "Refresh",
      fn: () => {
        const connected = scanDevices();
        selectBestDevices(connected);
        updateMenu(connected);
      },
    },
    { title: "Rescan Bluetooth Devices", fn: scanBluetoothDevices },
    { title: "Edit Priorities...", fn: openEditor },
    {
      title: "Edit Config File...",
      fn: () => hs.urlevent.openURL(hs.fs.urlFromPath(AudioPilot.configPath)),
    },
  ]);
}

/**
 * Adds paired audio devices, connected or not, from
 * `system_profiler SPBluetoothDataType -json`.
 * @param {string} json
 */
function mergeBluetoothDevices(json) {
  const data = parseObject(json);
  if (!data) {
    warn("Could not parse Bluetooth device data");
    return;
  }
  const entries = list(data.SPBluetoothDataType).flatMap((block) => [
    ...list(block.device_connected),
    ...list(block.device_not_connected),
  ]);
  let changed = false;
  for (const [deviceName, device] of entries.flatMap(Object.entries)) {
    const address = device?.device_address;
    if (!address) continue;
    for (const direction of BT_AUDIO_TYPES[device.device_minorType] ?? []) {
      // CoreAudio's uid for a Bluetooth device: its MAC address and direction.
      const uid = `${address.replaceAll(":", "-")}:${direction}`;
      if (remember(direction, uid, deviceName)) changed = true;
    }
  }
  if (changed) {
    saveConfig();
    updateMenu();
  }
}

function scanBluetoothDevices() {
  if (scanningBluetooth) return;
  scanningBluetooth = true;
  // The generated types make runAsync's optional arguments required.
  const runAsync = /** @type {RunTask} */ (
    /** @type {unknown} */ (hs.task.runAsync)
  );
  runAsync("/usr/sbin/system_profiler", ["SPBluetoothDataType", "-json"])
    .then(({ stdout }) => mergeBluetoothDevices(stdout))
    .catch((error) => warn(`Bluetooth scan failed: ${error.message}`))
    .finally(() => {
      scanningBluetooth = false;
    });
}

/** @param {Direction} direction */
function editorLists(direction) {
  const priority = config[`${direction}Priority`];
  const known = config.knownDevices[direction];
  return {
    priority: priority.map((uid) => ({
      uid,
      name: known.find((d) => d.uid === uid)?.name ?? uid,
    })),
    unranked: known.filter((d) => !priority.includes(d.uid)),
  };
}

function editorHTML() {
  const page = readText(`${__dirname}/lib/editor.html`);
  const sortable = readText(`${__dirname}/lib/vendor/Sortable.min.js`);
  if (page === null || sortable === null) {
    logError(`Editor files not found in ${__dirname}/lib`);
    return null;
  }
  // Escaped so that a device name cannot end the script element.
  const state = JSON.stringify({
    output: editorLists("output"),
    input: editorLists("input"),
  }).replaceAll("<", "\\u003c");
  // The page has no base URL, so Sortable has to be inlined. The replacers are
  // functions so that "$" is taken literally.
  return page
    .replace(
      "</head>",
      () => `<script>window.__initialState=${state};</script></head>`,
    )
    .replace(SORTABLE_TAG, () => `<script>${sortable}</script>`);
}

function closeEditor() {
  const window = editor;
  editor = null;
  window?.destroy();
}

function focusEditor() {
  editor?.show();
  // Hammerspoon runs in the background, so showing a window does not bring it forward.
  hs.application.fromPID(hs.appinfo.pid)?.setFrontmost(false);
}

/**
 * @param {Direction} direction
 * @param {string[]} uids devices removed with the editor's "forget" button
 */
function forgetDevices(direction, uids = []) {
  config.knownDevices[direction] = config.knownDevices[direction].filter(
    (device) => !uids.includes(device.uid),
  );
}

/** @param {any} message what the editor page posted */
function onEditorMessage(message) {
  if (message.action === "save") {
    config.outputPriority = list(message.outputPriority);
    config.inputPriority = list(message.inputPriority);
    forgetDevices("output", message.forgetOutput);
    forgetDevices("input", message.forgetInput);
    keepFile = false;
    saveConfig();
    const connected = scanDevices();
    selectBestDevices(connected);
    updateMenu(connected);
  }
  closeEditor();
}

function openEditor() {
  if (editor) {
    focusEditor();
    return;
  }
  const html = editorHTML();
  if (html === null) return;
  const webview = hs.ui
    .webview()
    .onMessage(MESSAGE_HANDLER, onEditorMessage)
    .loadHTML(html);
  const { w, h } = EDITOR_SIZE;
  const screen = hs.screen.main()?.frame ?? { x: 0, y: 0, w, h };
  editor = hs.ui
    .window({
      x: screen.x + (screen.w - w) / 2,
      y: screen.y + (screen.h - h) / 2,
      w,
      h,
    })
    .windowTitle("Audio Device Priorities")
    .allowResize(false)
    .miniaturizable(false)
    .webview(webview)
    // The close button only hides the window.
    .onHide(closeEditor);
  focusEditor();
}

/**
 * Switches audio devices according to a priority list, whenever devices are
 * connected or disconnected, and shows them in a menu bar item.
 * @namespace AudioPilot
 */
const AudioPilot = {
  /** The JSON config file, read by `start()`. */
  configPath: "~/.config/AudioPilot/config.json",
  /** Seconds to wait before sending one notification for the device changes. */
  notifyDelay: 5,
  /** @type {MenuIcon} menu bar title, or `{ image }` naming a macOS system image */
  menuIcon: "🔊",
  /** @type {MenuIcon} shown while the default output is muted or at volume 0 */
  mutedIcon: "🔇",

  /**
   * Sets properties. `iconPreset` ("color" or "bw") sets both icons; icons given
   * in the same call win.
   * @param {Options} options
   */
  configure({ iconPreset, configPath, notifyDelay, menuIcon, mutedIcon }) {
    if (iconPreset !== undefined) {
      const preset = ICON_PRESETS[iconPreset];
      if (!preset) {
        throw new Error(
          `${name}: Unknown iconPreset: ${iconPreset} (use "color" or "bw")`,
        );
      }
      Object.assign(AudioPilot, preset);
    }
    const given = { configPath, notifyDelay, menuIcon, mutedIcon };
    for (const [key, value] of Object.entries(given)) {
      if (value !== undefined) Object.assign(AudioPilot, { [key]: value });
    }
    return AudioPilot;
  },

  /** Loads the config, adds the menu bar item, switches devices and starts watching. */
  start() {
    AudioPilot.stop();
    loadConfig();
    menu = hs.menubar.create(false);
    appliedIcon = "";
    // So that a reload while already on the best devices says nothing.
    announced = {
      output: defaultDevice("output")?.uid,
      input: defaultDevice("input")?.uid,
    };
    const connected = scanDevices();
    selectBestDevices(connected);
    updateMenu(connected);
    scanBluetoothDevices();
    for (const event of DEVICE_EVENTS)
      hs.audiodevice.on(event, onDevicesChanged);
    for (const event of DEFAULT_EVENTS)
      hs.audiodevice.on(event, onDefaultChanged);
    return AudioPilot;
  },

  /** Stops watching, sends any pending notification and removes the menu bar item. */
  stop() {
    if (!menu) return AudioPilot;
    for (const event of DEVICE_EVENTS)
      hs.audiodevice.off(event, onDevicesChanged);
    for (const event of DEFAULT_EVENTS)
      hs.audiodevice.off(event, onDefaultChanged);
    notifyTimer?.stop();
    flushNotification();
    watchOutput(null);
    menu.destroy();
    menu = null;
    closeEditor();
    return AudioPilot;
  },
};

module.exports = AudioPilot;
