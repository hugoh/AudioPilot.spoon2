// Run in the Hammerspoon 2 console:
//   require("~/Code/hugoh/AudioPilot.spoon2/smoke.js")
// It uses a scratch config with no priorities, so nothing is switched unless you
// rank a device in the editor and save. The real config is only read.
const realConfig = "~/.config/AudioPilot/config.json";
if (hs.fs.exists(realConfig)) {
  const { outputPriority = [], inputPriority = [] } = JSON.parse(
    hs.fs.read(realConfig, 0, 0),
  );
  const connected = [
    ...hs.audiodevice.allOutputDevices(),
    ...hs.audiodevice.allInputDevices(),
  ];
  for (const uid of [...outputPriority, ...inputPriority]) {
    const device = connected.find((d) => d.uid === uid);
    console.log(`${uid}: ${device ? device.name : "not connected"}`);
  }
}

const audioPilot = hs.spoons.load("AudioPilot", { path: __dirname });
audioPilot
  .configure({
    configPath: `${hs.fs.tempDirectory()}AudioPilot-smoke.json`,
    notifyDelay: 1,
    iconPreset: "bw",
  })
  .start();

console.log(`Check:
1. The uids above name the right devices.
2. A monochrome speaker icon is in the menu bar and follows light/dark mode.
3. Muting or setting the volume to 0 changes it, also after switching output.
4. The menu lists the current devices; connecting a device updates it.
5. A few seconds later, paired Bluetooth devices (even with accented or curly
   quote names) are listed under "Edit Priorities...".
6. The editor comes to the front, rows can be dragged, Save and Cancel close it,
   and it reopens after the red close button.
7. Ranking a device and saving switches to it and shows a silent notification.
8. "Edit Config File..." opens the scratch config.
When done: require("${__filename}").stop()`);

module.exports = audioPilot;
