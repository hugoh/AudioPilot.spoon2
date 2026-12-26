const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHs, loadSpoon } = require("hs2-mock");

const ROOT = fs.realpathSync(path.join(__dirname, ".."));
const CONFIG = "~/.config/AudioPilot/config.json";
const BW_LOW = "NSTouchBarAudioOutputVolumeLowTemplate";
const BW_OFF = "NSTouchBarAudioOutputVolumeOffTemplate";
const SYSTEM_PROFILER = "/usr/sbin/system_profiler";

function setup(t, config) {
  const logs = {};
  for (const level of ["info", "warn", "error", "debug"]) {
    logs[level] = [];
    t.mock.method(console, level, (...args) =>
      logs[level].push(args.join(" ")),
    );
  }
  const { hs, ctl } = createHs();
  // The spoon's own files, in the mock's in-memory file system.
  for (const file of ["lib/editor.html", "lib/vendor/Sortable.min.js"]) {
    const full = path.join(ROOT, file);
    ctl.files.set(full, fs.readFileSync(full, "utf8"));
  }
  if (config !== undefined) {
    ctl.files.set(
      CONFIG,
      typeof config === "string" ? config : JSON.stringify(config),
    );
  }
  const writes = [];
  const write = hs.fs.write;
  hs.fs.write = (file, content) => {
    writes.push(file);
    return write(file, content);
  };
  const spoon = loadSpoon(ROOT, hs);
  t.after(() => spoon.stop());

  const speaker = (name, uid = name) => ctl.addAudioDevice({ name, uid });
  const mic = (name, uid = name) =>
    ctl.addAudioDevice({ name, uid, input: true });
  const saved = () => JSON.parse(ctl.files.get(CONFIG));
  const menubar = () => ctl.menubarItems.at(-1);
  const titles = () => menubar().menu.map((item) => item.title);
  const choose = (title) =>
    menubar()
      .menu.find((item) => item.title === title)
      .fn();
  const output = () => hs.audiodevice.defaultOutputDevice();
  const input = () => hs.audiodevice.defaultInputDevice();
  const editor = () => ctl.windows.at(-1);
  const send = (body) => editor().view.post("AudioPilotEditor", body);
  const save = (body = {}) =>
    send({
      action: "save",
      outputPriority: [],
      inputPriority: [],
      forgetOutput: [],
      forgetInput: [],
      ...body,
    });
  const state = () =>
    JSON.parse(
      /window\.__initialState=(.*?);<\/script>/s.exec(editor().view.html)[1],
    );
  return {
    hs,
    ctl,
    spoon,
    logs,
    writes,
    speaker,
    mic,
    saved,
    menubar,
    titles,
    choose,
    output,
    input,
    editor,
    send,
    save,
    state,
  };
}

const priorities = (outputPriority = [], inputPriority = [], known = {}) => ({
  outputPriority,
  inputPriority,
  knownDevices: { output: [], input: [], ...known },
});

test("has the Lua defaults and no spoon.json metadata of its own", (t) => {
  const { spoon } = setup(t);
  assert.equal(spoon.name, "AudioPilot");
  assert.equal(spoon.configPath, CONFIG);
  assert.equal(spoon.notifyDelay, 5);
  assert.equal(spoon.menuIcon, "🔊");
  assert.equal(spoon.mutedIcon, "🔇");
});

test("settings are read from the spoon's properties", (t) => {
  const { spoon } = setup(t);
  Object.assign(spoon, { notifyDelay: 3, menuIcon: "x" });
  assert.equal(spoon.notifyDelay, 3);
  assert.equal(spoon.menuIcon, "x");
  assert.equal(spoon.configPath, CONFIG);
});

test("iconPreset sets both icons, and icons set after it win", (t) => {
  const { spoon } = setup(t);
  Object.assign(spoon, { iconPreset: "bw" });
  assert.deepEqual(spoon.menuIcon, { image: BW_LOW });
  assert.deepEqual(spoon.mutedIcon, { image: BW_OFF });
  Object.assign(spoon, { iconPreset: "color" });
  assert.equal(spoon.menuIcon, "🔊");
  assert.equal(spoon.mutedIcon, "🔇");
  Object.assign(spoon, { iconPreset: "bw", mutedIcon: "x" });
  assert.deepEqual(spoon.menuIcon, { image: BW_LOW });
  assert.equal(spoon.mutedIcon, "x");
  assert.throws(
    () => Object.assign(spoon, { iconPreset: "nope" }),
    /Unknown iconPreset/,
  );
});

test("start() and stop() return the spoon and are safe to call twice", (t) => {
  const { ctl, spoon } = setup(t);
  assert.equal(spoon.start(), spoon);
  assert.equal(spoon.start(), spoon);
  assert.equal(ctl.menubarItems.length, 2);
  assert.equal(ctl.menubarItems[0].destroyed, true);
  assert.equal(spoon.stop(), spoon);
  assert.equal(spoon.stop(), spoon);
  assert.equal(ctl.menubarItems[1].destroyed, true);
  assert.equal(ctl.audioListeners(), 0);
});

test("creates a default config file, and its directory", (t) => {
  const { ctl, spoon, saved, logs } = setup(t);
  spoon.start();
  assert.deepEqual(saved(), priorities());
  assert.ok(ctl.dirs.includes("~/.config/AudioPilot"));
  assert.ok(logs.info.some((line) => line.includes("Config saved")));
  assert.deepEqual(logs.error, []);
});

test("reads the Lua spoon's config file", (t) => {
  const known = { output: [{ uid: "a", name: "A" }] };
  const { spoon, saved } = setup(t, priorities(["a", "b"], ["m"], known));
  spoon.start();
  assert.deepEqual(saved(), priorities(["a", "b"], ["m"], known));
});

test("tolerates empty objects for lists and drops malformed known devices", (t) => {
  const { spoon, saved } = setup(t, {
    outputPriority: {},
    knownDevices: { output: ["junk", { name: "no uid" }, { uid: "u" }] },
  });
  spoon.start();
  assert.deepEqual(
    saved(),
    priorities([], [], { output: [{ uid: "u", name: "u" }] }),
  );
});

test("starting with a complete config file does not rewrite it", (t) => {
  const text = JSON.stringify({ ...priorities(["a"], ["m"]) });
  const { ctl, spoon, writes } = setup(t, text);
  spoon.start();
  assert.deepEqual(writes, []);
  assert.equal(ctl.files.get(CONFIG), text);
});

test("keys the spoon does not know survive a start and a save", (t) => {
  const { spoon, saved, speaker, choose, save } = setup(t, {
    ...priorities(),
    notes: "mine",
  });
  speaker("A");
  spoon.start();
  assert.equal(saved().notes, "mine");
  choose("Edit Priorities...");
  save({ outputPriority: ["A"] });
  assert.equal(saved().notes, "mine");
  assert.deepEqual(saved().outputPriority, ["A"]);
});

test("leaves an unparsable config file untouched, even as devices appear", (t) => {
  const { ctl, spoon, logs, speaker, titles } = setup(t, "not json");
  speaker("A");
  spoon.start();
  speaker("B");
  assert.equal(ctl.files.get(CONFIG), "not json");
  assert.ok(logs.warn.some((line) => line.includes("could not be parsed")));
  assert.ok(titles().includes("Output Priority:"));
});

test("saving from the editor replaces an unparsable config file", (t) => {
  const { spoon, saved, choose, save } = setup(t, "not json");
  spoon.start();
  choose("Edit Priorities...");
  save({ outputPriority: ["a"] });
  assert.deepEqual(saved().outputPriority, ["a"]);
});

test("logs an error when the config file cannot be written", (t) => {
  const { ctl, spoon, logs } = setup(t);
  ctl.writeFails = true;
  spoon.start();
  assert.ok(logs.error.some((line) => line.includes("Failed to save config")));
  assert.ok(!logs.info.some((line) => line.includes("Config saved")));
});

test("remembers connected devices, saving only when something changed", (t) => {
  const { ctl, spoon, speaker, mic, saved, writes, choose } = setup(t);
  const speakers = speaker("Old Name", "s");
  spoon.start();
  mic("Mic", "m");
  assert.deepEqual(saved().knownDevices, {
    output: [{ uid: "s", name: "Old Name" }],
    input: [{ uid: "m", name: "Mic" }],
  });
  const count = writes.length;
  choose("Refresh");
  assert.equal(writes.length, count);
  ctl.updateAudioDevice(speakers, { name: "New Name" });
  choose("Refresh");
  assert.deepEqual(saved().knownDevices.output, [
    { uid: "s", name: "New Name" },
  ]);
});

test("selects the first available device of each priority list", (t) => {
  const { spoon, speaker, mic, output, input } = setup(
    t,
    priorities(["gone", "b", "c"], ["gone", "m"]),
  );
  speaker("c");
  speaker("b");
  mic("m");
  spoon.start();
  assert.equal(output().uid, "b");
  assert.equal(input().uid, "m");
});

test("matches by uid, whatever the name", (t) => {
  const { spoon, speaker, output } = setup(t, priorities(["b"]));
  speaker("USB Audio", "a");
  const wanted = speaker("USB Audio", "b");
  spoon.start();
  assert.equal(output(), wanted);
});

test("leaves the devices alone when none in the list is connected", (t) => {
  const { spoon, speaker, output, logs } = setup(t, priorities(["gone"]));
  speaker("a");
  spoon.start();
  assert.equal(output(), null);
  assert.ok(
    logs.warn.some((line) => line.includes("No priority output device")),
  );
});

test("does not switch to a device that is already the default", (t) => {
  const { spoon, speaker, mic } = setup(t, priorities(["a"], ["m"]));
  const a = speaker("a");
  const m = mic("m");
  a.setDefaultOutputDevice();
  m.setDefaultInputDevice();
  let switches = 0;
  a.setDefaultOutputDevice = () => switches++;
  m.setDefaultInputDevice = () => switches++;
  spoon.start();
  assert.equal(switches, 0);
});

test("switches when devices connect and disconnect", (t) => {
  const { ctl, spoon, speaker, output } = setup(t, priorities(["a", "b"]));
  speaker("b");
  spoon.start();
  const a = speaker("a");
  assert.equal(output().uid, "a");
  ctl.removeAudioDevice(a);
  assert.equal(output().uid, "b");
});

test("a manual default change only rebuilds the menu", (t) => {
  const { ctl, spoon, speaker, mic, output, input, titles } = setup(
    t,
    priorities(["a"], ["m"]),
  );
  speaker("a");
  const b = speaker("b");
  mic("m");
  const n = mic("n");
  spoon.start();
  ctl.setDefaultAudioDevice("output", b);
  assert.equal(output(), b);
  assert.ok(titles().includes("Output: b"));
  ctl.setDefaultAudioDevice("input", n);
  assert.equal(input(), n);
  assert.ok(titles().includes("Input:  n"));
});

test("rebuilds the menu on connect even without a switch", (t) => {
  const { spoon, speaker, titles } = setup(t, priorities(["a", "b"]));
  speaker("a");
  spoon.start();
  assert.ok(titles().includes("  b (disconnected)"));
  speaker("b");
  assert.ok(!titles().includes("  b (disconnected)"));
});

test("notifies a switch after notifyDelay, in one silent notification", async (t) => {
  const { ctl, spoon, speaker, mic } = setup(t, priorities(["a"], ["m"]));
  spoon.start();
  speaker("a", "a");
  mic("m", "m");
  await ctl.advance(4);
  assert.deepEqual(ctl.notifications, []);
  await ctl.advance(1);
  assert.deepEqual(
    ctl.notifications.map((n) => n.options),
    [{ title: "AudioPilot", body: "output → a\ninput → m", sound: false }],
  );
});

test("notifies when macOS switched to the best device first", async (t) => {
  const { hs, ctl, spoon, speaker, choose } = setup(t, priorities(["a"]));
  hs.audiodevice.defaultOutputDevice = () =>
    hs.audiodevice.allOutputDevices()[0] ?? null;
  spoon.start();
  speaker("a").setDefaultOutputDevice = () => assert.fail("switched");
  choose("Refresh");
  await ctl.advance(5);
  choose("Refresh");
  await ctl.advance(5);
  assert.deepEqual(
    ctl.notifications.map((n) => n.body),
    ["output → a"],
  );
});

test("says nothing on start when the best device is already current", async (t) => {
  const { ctl, spoon, speaker } = setup(t, priorities(["a"]));
  speaker("a").setDefaultOutputDevice();
  spoon.start();
  await ctl.advance(5);
  assert.deepEqual(ctl.notifications, []);
});

test("says nothing when the net change is zero", async (t) => {
  const { ctl, spoon, speaker } = setup(t, priorities(["b", "a"]));
  speaker("a").setDefaultOutputDevice();
  spoon.start();
  const b = speaker("b");
  ctl.removeAudioDevice(b);
  await ctl.advance(5);
  assert.deepEqual(ctl.notifications, []);
});

test("notifies at once when notifyDelay is 0", (t) => {
  const { ctl, spoon, speaker } = setup(t, priorities(["a"]));
  Object.assign(spoon, { notifyDelay: 0 }).start();
  speaker("a");
  assert.equal(ctl.notifications.length, 1);
});

test("stop() sends the pending notification once", async (t) => {
  const { ctl, spoon, speaker } = setup(t, priorities(["a"]));
  speaker("a");
  spoon.start();
  assert.deepEqual(ctl.notifications, []);
  spoon.stop();
  await ctl.advance(10);
  assert.equal(ctl.notifications.length, 1);
});

test("the menu lists the current devices and priorities", (t) => {
  const { spoon, speaker, mic, titles, menubar } = setup(
    t,
    priorities(["spk", "hp", "gone"], ["m"], {
      output: [{ uid: "gone", name: "Old Headset" }],
    }),
  );
  speaker("Speakers", "spk");
  speaker("Headphones", "hp");
  mic("Microphone", "m");
  spoon.start();
  assert.deepEqual(titles(), [
    "Output: Speakers",
    "Input:  Microphone",
    "-",
    "Output Priority:",
    "* Speakers",
    "  Headphones",
    "  Old Headset (disconnected)",
    "-",
    "Input Priority:",
    "* Microphone",
    "-",
    "Refresh",
    "Rescan Bluetooth Devices",
    "Edit Priorities...",
    "Edit Config File...",
  ]);
  for (const item of menubar().menu.filter((i) => !i.fn && i.title !== "-"))
    assert.equal(item.disabled, true, item.title);
});

test("the menu says Unknown without default devices", (t) => {
  const { spoon, titles } = setup(t);
  spoon.start();
  assert.deepEqual(titles().slice(0, 2), [
    "Output: Unknown",
    "Input:  Unknown",
  ]);
});

test("Refresh switches to the best devices", (t) => {
  const { spoon, speaker, mic, output, input, choose } = setup(
    t,
    priorities(["a"], ["m"]),
  );
  speaker("a");
  const b = speaker("b");
  mic("m");
  const n = mic("n");
  spoon.start();
  b.setDefaultOutputDevice();
  n.setDefaultInputDevice();
  choose("Refresh");
  assert.equal(output().uid, "a");
  assert.equal(input().uid, "m");
});

test("Edit Config File... opens the config file", (t) => {
  const { ctl, spoon, choose } = setup(t);
  Object.assign(spoon, { configPath: "/tmp/a b.json" }).start();
  choose("Edit Config File...");
  assert.deepEqual(ctl.openedURLs, ["file:///tmp/a%20b.json"]);
});

test("the menu bar icon follows the output's mute and volume", (t) => {
  const { ctl, spoon, speaker, menubar } = setup(t);
  const a = speaker("a");
  a.setDefaultOutputDevice();
  spoon.start();
  assert.equal(menubar().item.title, "🔊");
  ctl.updateAudioDevice(a, { muted: true });
  assert.equal(menubar().item.title, "🔇");
  ctl.updateAudioDevice(a, { muted: false });
  assert.equal(menubar().item.title, "🔊");
  ctl.updateAudioDevice(a, { volume: 0 });
  assert.equal(menubar().item.title, "🔇");
});

test("uses the configured mutedIcon", (t) => {
  const { spoon, speaker, menubar } = setup(t);
  const a = speaker("a");
  a.muted = true;
  a.setDefaultOutputDevice();
  Object.assign(spoon, { mutedIcon: "x" }).start();
  assert.equal(menubar().item.title, "x");
});

test("watches only the current default output", (t) => {
  const { ctl, spoon, speaker, menubar } = setup(t);
  const a = speaker("a");
  const b = speaker("b");
  a.setDefaultOutputDevice();
  spoon.start();
  const listeners = ctl.audioListeners();
  ctl.setDefaultAudioDevice("output", b);
  assert.equal(ctl.audioListeners(), listeners);
  ctl.updateAudioDevice(a, { muted: true });
  assert.equal(menubar().item.title, "🔊");
  ctl.updateAudioDevice(b, { muted: true });
  assert.equal(menubar().item.title, "🔇");
});

test("an output that cannot be watched does not break the menu", (t) => {
  const { spoon, speaker, titles, logs } = setup(t);
  const a = speaker("a");
  a.on = () => {
    throw new Error("failed to start watcher");
  };
  a.setDefaultOutputDevice();
  spoon.start();
  assert.equal(titles()[0], "Output: a");
  assert.ok(logs.warn.some((line) => line.includes("Cannot watch")));
});

test("shows a system image as an 18pt template icon", (t) => {
  const { ctl, spoon, speaker, menubar } = setup(t);
  ctl.images.add(BW_LOW).add(BW_OFF);
  const a = speaker("a");
  a.setDefaultOutputDevice();
  Object.assign(spoon, { iconPreset: "bw" }).start();
  const { icon, item } = menubar();
  assert.equal(icon.name, BW_LOW);
  assert.equal(icon.template, true);
  assert.deepEqual([icon.size.w, icon.size.h], [18, 18]);
  assert.equal(item.title, "");
  ctl.updateAudioDevice(a, { muted: true });
  assert.equal(menubar().icon.name, BW_OFF);
});

test("switching between an image and a text icon clears the other", (t) => {
  const { ctl, spoon, speaker, menubar } = setup(t);
  ctl.images.add(BW_OFF);
  const a = speaker("a");
  a.setDefaultOutputDevice();
  Object.assign(spoon, { mutedIcon: { image: BW_OFF } }).start();
  ctl.updateAudioDevice(a, { muted: true });
  assert.equal(menubar().item.title, "");
  ctl.updateAudioDevice(a, { muted: false });
  assert.equal(menubar().icon, null);
  assert.equal(menubar().item.title, "🔊");
});

test("logs an unknown system image and falls back to text, so the menu stays reachable", (t) => {
  const { spoon, menubar, logs } = setup(t);
  Object.assign(spoon, { menuIcon: { image: "Bogus" } }).start();
  assert.equal(menubar().icon, null);
  assert.equal(menubar().item.title, "🔊");
  assert.ok(logs.error.some((line) => line.includes("Bogus")));
});

test("an output that cannot be unwatched does not break the menu", (t) => {
  const { ctl, spoon, speaker, titles, logs } = setup(t);
  const a = speaker("a");
  const b = speaker("b");
  a.setDefaultOutputDevice();
  spoon.start();
  a.off = () => {
    throw new Error("device is gone");
  };
  ctl.setDefaultAudioDevice("output", b);
  assert.equal(titles()[0], "Output: b");
  ctl.updateAudioDevice(b, { muted: true });
  assert.ok(logs.warn.some((line) => line.includes("Cannot stop watching")));
  assert.equal(ctl.menubarItems.at(-1).item.title, "🔇");
});

test("the icon is not rebuilt for a volume change that leaves it as it was", (t) => {
  const { ctl, spoon, speaker, menubar } = setup(t);
  ctl.images.add(BW_LOW).add(BW_OFF);
  const a = speaker("a");
  a.setDefaultOutputDevice();
  Object.assign(spoon, { iconPreset: "bw" }).start();
  const before = menubar().icon;
  ctl.updateAudioDevice(a, { volume: 0.4 });
  ctl.updateAudioDevice(a, { volume: 0.6 });
  assert.equal(menubar().icon, before);
});

test("a device change scans the devices once", (t) => {
  const { hs, spoon, speaker } = setup(t);
  speaker("a");
  spoon.start();
  let scans = 0;
  const all = hs.audiodevice.allOutputDevices;
  hs.audiodevice.allOutputDevices = () => {
    scans++;
    return all();
  };
  speaker("b");
  assert.equal(scans, 1);
});

test("the editor gets ranked and other known devices", (t) => {
  const { spoon, choose, state, editor, ctl } = setup(
    t,
    priorities(["spk", "unnamed"], ["m"], {
      output: [
        { uid: "spk", name: "Speakers" },
        { uid: "hp", name: "</script> $& Head" },
      ],
      input: [
        { uid: "m", name: "Microphone" },
        { uid: "x", name: "ExtraMic" },
      ],
    }),
  );
  spoon.start();
  choose("Edit Priorities...");
  assert.deepEqual(state(), {
    output: {
      priority: [
        { uid: "spk", name: "Speakers" },
        { uid: "unnamed", name: "unnamed" },
      ],
      unranked: [{ uid: "hp", name: "</script> $& Head" }],
    },
    input: {
      priority: [{ uid: "m", name: "Microphone" }],
      unranked: [{ uid: "x", name: "ExtraMic" }],
    },
  });
  assert.equal(editor().shown, true);
  assert.equal(editor().title, "Audio Device Priorities");
  assert.deepEqual([editor().rect.w, editor().rect.h], [480, 620]);
  assert.equal(ctl.frontmostRequests, 1);
});

test("the editor page has Sortable inlined", (t) => {
  const { spoon, choose, editor } = setup(t);
  spoon.start();
  choose("Edit Priorities...");
  const sortable = fs.readFileSync(
    path.join(ROOT, "lib/vendor/Sortable.min.js"),
    "utf8",
  );
  assert.ok(editor().view.html.includes(`<script>${sortable}</script>`));
  assert.ok(!editor().view.html.includes('src="vendor/'));
});

test("a second Edit Priorities... focuses the open editor", (t) => {
  const { ctl, spoon, choose, editor } = setup(t);
  spoon.start();
  choose("Edit Priorities...");
  choose("Edit Priorities...");
  assert.equal(ctl.windows.length, 1);
  assert.equal(editor().shows, 2);
  assert.equal(ctl.frontmostRequests, 2);
});

test("closing the editor window destroys it", (t) => {
  const { ctl, spoon, choose, editor } = setup(t);
  spoon.start();
  choose("Edit Priorities...");
  editor().userClose();
  assert.equal(editor().destroyed, true);
  choose("Edit Priorities...");
  assert.equal(ctl.windows.length, 2);
});

test("Save writes the priorities, switches and closes", (t) => {
  const { spoon, speaker, mic, output, input, choose, save, saved, editor } =
    setup(t);
  speaker("a");
  mic("m");
  spoon.start();
  choose("Edit Priorities...");
  save({ outputPriority: ["a"], inputPriority: ["m"] });
  assert.deepEqual(saved().outputPriority, ["a"]);
  assert.deepEqual(saved().inputPriority, ["m"]);
  assert.equal(output().uid, "a");
  assert.equal(input().uid, "m");
  assert.equal(editor().destroyed, true);
});

test("Save forgets the removed devices and keeps the rest", (t) => {
  const devices = [
    { uid: "gone", name: "Gone" },
    { uid: "also", name: "Also" },
    { uid: "keep", name: "Keep" },
  ];
  const { spoon, choose, save, saved } = setup(
    t,
    priorities([], [], { output: devices, input: devices }),
  );
  spoon.start();
  choose("Edit Priorities...");
  save({ forgetOutput: ["gone", "also"], forgetInput: ["gone"] });
  assert.deepEqual(
    saved().knownDevices.output.map((d) => d.uid),
    ["keep"],
  );
  assert.deepEqual(
    saved().knownDevices.input.map((d) => d.uid),
    ["also", "keep"],
  );
});

test("Save without forget lists keeps the known devices", (t) => {
  const known = { output: [{ uid: "keep", name: "Keep" }] };
  const { spoon, choose, send, saved } = setup(t, priorities([], [], known));
  spoon.start();
  choose("Edit Priorities...");
  send({ action: "save", outputPriority: [], inputPriority: [] });
  assert.deepEqual(saved().knownDevices.output, known.output);
});

test("Cancel closes without changing the config", (t) => {
  const { spoon, choose, send, saved, editor } = setup(
    t,
    priorities(["original"]),
  );
  spoon.start();
  choose("Edit Priorities...");
  send({ action: "cancel" });
  assert.deepEqual(saved().outputPriority, ["original"]);
  assert.equal(editor().destroyed, true);
});

test("stop() closes an open editor", (t) => {
  const { spoon, choose, editor } = setup(t);
  spoon.start();
  choose("Edit Priorities...");
  spoon.stop();
  assert.equal(editor().destroyed, true);
});

const bluetooth = JSON.stringify({
  SPBluetoothDataType: [
    {
      device_connected: [{ Phone: { device_address: "74:42:18:CC:B2:D5" } }],
      device_not_connected: [
        {
          "Bose QC": {
            device_minorType: "Headset",
            device_address: "E4:58:BC:D4:81:B5",
          },
        },
        {
          Speaker: {
            device_minorType: "Speaker",
            device_address: "5C:52:30:DB:6E:80",
          },
        },
        {
          Keyboard: {
            device_minorType: "Keyboard",
            device_address: "AA:BB:CC:DD:EE:FF",
          },
        },
        { "No Addr": { device_minorType: "Speaker" } },
      ],
    },
  ],
});

test("start() scans for paired Bluetooth audio devices", async (t) => {
  const { ctl, spoon, saved, logs } = setup(t);
  spoon.start();
  const [task] = ctl.tasks;
  assert.equal(task.launchPath, SYSTEM_PROFILER);
  assert.deepEqual(task.args, ["SPBluetoothDataType", "-json"]);
  task.finish({ stdout: bluetooth });
  await ctl.flush();
  assert.deepEqual(saved().knownDevices, {
    output: [
      { uid: "E4-58-BC-D4-81-B5:output", name: "Bose QC" },
      { uid: "5C-52-30-DB-6E-80:output", name: "Speaker" },
    ],
    input: [{ uid: "E4-58-BC-D4-81-B5:input", name: "Bose QC" }],
  });
  assert.deepEqual(
    logs.warn.filter((l) => l.includes("Bluetooth")),
    [],
  );
});

test("rescanning Bluetooth devices does not duplicate or rewrite", async (t) => {
  const { ctl, spoon, saved, choose, writes } = setup(t);
  spoon.start();
  ctl.tasks[0].finish({ stdout: bluetooth });
  await ctl.flush();
  const count = writes.length;
  choose("Rescan Bluetooth Devices");
  ctl.tasks[1].finish({ stdout: bluetooth });
  await ctl.flush();
  assert.equal(saved().knownDevices.output.length, 2);
  assert.equal(writes.length, count);
});

test("warns about unusable Bluetooth data and failed scans", async (t) => {
  const { ctl, spoon, choose, logs } = setup(t);
  spoon.start();
  ctl.tasks[0].finish({ stdout: "garbage" });
  await ctl.flush();
  choose("Rescan Bluetooth Devices");
  ctl.tasks[1].finish({ exitCode: 3 });
  await ctl.flush();
  assert.ok(
    logs.warn.some((l) => l.includes("Could not parse Bluetooth device data")),
  );
  assert.ok(logs.warn.some((l) => l.includes("Bluetooth scan failed")));
});

test("rescanning while a scan runs does not start another", async (t) => {
  const { ctl, spoon, choose } = setup(t);
  spoon.start();
  choose("Rescan Bluetooth Devices");
  choose("Rescan Bluetooth Devices");
  assert.equal(ctl.tasks.length, 1);
  ctl.tasks[0].finish({ stdout: bluetooth });
  await ctl.flush();
  choose("Rescan Bluetooth Devices");
  assert.equal(ctl.tasks.length, 2);
});

test("a Bluetooth scan finishing after stop() does not touch the menu", async (t) => {
  const { ctl, spoon, saved, logs } = setup(t);
  spoon.start();
  spoon.stop();
  ctl.tasks[0].finish({ stdout: bluetooth });
  await ctl.flush();
  assert.equal(saved().knownDevices.output.length, 2);
  assert.deepEqual(
    logs.warn.filter((l) => l.includes("Bluetooth")),
    [],
  );
  assert.equal(ctl.audioListeners(), 0);
});

test("the committed Sortable is the version in package.json", () => {
  const shipped = path.join(ROOT, "lib/vendor/Sortable.min.js");
  const installed = require.resolve("sortablejs/Sortable.min.js");
  assert.equal(
    fs.readFileSync(shipped, "utf8"),
    fs.readFileSync(installed, "utf8"),
  );
});

test("names its menu bar item, so that macOS keeps its position", (t) => {
  const { ctl, spoon } = setup(t);
  spoon.start();
  assert.equal(ctl.menubarItems.at(-1).autosaveName, "AudioPilot");
});
