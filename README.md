# AudioPilot

A [Hammerspoon 2](https://github.com/Hammerspoon/Hammerspoon2) Spoon that switches audio devices by priority:
when devices are connected or disconnected, it selects the highest-priority available output and input. The
Hammerspoon 1 version is [AudioPilot.spoon](https://github.com/hugoh/AudioPilot.spoon); both use the same
config file.

- Separate priority lists for output and input, edited with drag and drop
- Remembers every device seen, including paired Bluetooth devices that are not connected
- Menu bar icon showing mute state, with the current devices and priority lists
- One silent notification per burst of device changes, also when macOS switched by itself

## Install

Add this to your Hammerspoon 2 config:

```js
hs.spoons.use("AudioPilot", {
  source:
    "https://github.com/hugoh/AudioPilot.spoon2/releases/latest/download/AudioPilot.spoon2.zip",
  start: true,
});
```

The first time it runs, it downloads and installs the Spoon in the background, with a notification when it is ready.
After that it loads the installed copy. The priority editor needs macOS 26 or later.

- **Update**: run `hs.spoons.update("AudioPilot")` in the console, then reload your config.
- **Pin a version**: use a [release](https://github.com/hugoh/AudioPilot.spoon2/releases)'s own zip URL as `source`, and
  its SHA-256, shown on the release page, as `sha256`.
- **Install by hand**: download `AudioPilot.spoon2.zip` from the
  [latest release](https://github.com/hugoh/AudioPilot.spoon2/releases/latest), unzip it, and double-click
  `AudioPilot.spoon2`. `source` is then not needed, but `hs.spoons.update()` can't update it.

Use the release zip, not `source: "hugoh/AudioPilot.spoon2"`: the repository is not a ready-to-run Spoon.

## Configure

The examples below leave out `source`: add their options to the `hs.spoons.use()` call above rather than calling it twice.

Set options with `config`, which applies them before `start()`:

```js
hs.spoons.use("AudioPilot", {
  config: {
    configPath: "~/.config/AudioPilot/config.json", // the default
    notifyDelay: 3, // seconds before one notification for a burst of changes (default: 5)
    iconPreset: "bw", // "color" (default: 🔊 / 🔇) or "bw" (monochrome system icons)
  },
  start: true,
});
```

`menuIcon` and `mutedIcon` set the icons one by one. List them after `iconPreset`, which sets both and is overridden by
what comes after it. Each is a title such as `"🔊"`,
or `{ image: "NSTouchBarAudioOutputVolumeLowTemplate" }` naming a macOS system image, shown as a template icon.
`mutedIcon` shows while the default output is muted or at volume 0.

## Config file

The file is created on first start. It is keyed by CoreAudio device UIDs, so it is easiest to manage with
**Edit Priorities...** in the menu.

```json
{
  "outputPriority": ["5C-52-30-DB-6E-80:output", "BuiltInSpeakerDevice"],
  "inputPriority": ["BuiltInMicrophoneDevice"],
  "knownDevices": {
    "output": [{ "uid": "5C-52-30-DB-6E-80:output", "name": "AirPods Pro" }],
    "input": [
      { "uid": "BuiltInMicrophoneDevice", "name": "MacBook Pro Microphone" }
    ]
  }
}
```

- `outputPriority`, `inputPriority`: device UIDs, most preferred first
- `knownDevices`: every device seen, updated automatically

A file that is not valid JSON is left alone until you save from the editor.

## Menu

- The current output and input device
- Both priority lists, with `*` marking the active device and `(disconnected)` the unavailable ones
- **Refresh**: apply the priorities again
- **Rescan Bluetooth Devices**: look for newly paired devices (also done on start)
- **Edit Priorities...**: reorder, add, remove and forget devices
- **Edit Config File...**: open the JSON file

A device you pick by hand stays selected until a device is connected or disconnected.

## Develop

`mise run test` type-checks and tests against [hs2-mock](https://github.com/hugoh/hs2-mock). To run the
working copy: `hs.spoons.load("AudioPilot", { path: "~/Code/hugoh/AudioPilot.spoon2" })`. `smoke.js` tries it
on a real machine.

`lib/vendor/Sortable.min.js` is [Sortable](https://github.com/SortableJS/Sortable) (MIT), committed so that
the Spoon works without `node_modules`. After changing its version in `package.json`, run `mise run vendor`.
