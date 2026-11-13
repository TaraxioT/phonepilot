// CANDIDATE mappings, confirmed by spikes S1 (ios) and S5 (android).
import type { SystemAction } from "./action.js";
import type { DeviceCommand } from "./device.js";

export const SYSTEM_KEYS: Record<"ios" | "android", Partial<Record<SystemAction, DeviceCommand[]>>> = {
  ios: {
    home: [{ op: "key", key: "h", mods: ["GUI"] }], search: [{ op: "key", key: " ", mods: ["GUI"] }],
    app_switcher: [{ op: "key", key: "TAB", mods: ["GUI"] }], keyboard_toggle: [{ op: "consumer", usage: "EJECT" }],
    volume_up: [{ op: "consumer", usage: "VOL_UP" }], volume_down: [{ op: "consumer", usage: "VOL_DOWN" }],
  },
  android: {
    home: [{ op: "consumer", usage: "HOME" }], back: [{ op: "consumer", usage: "BACK" }],
    // No search: consumer SEARCH reaches the foreground app as KEYCODE_SEARCH and opens nothing (spike S5); open_app uses
    // the app drawer's search instead (packages/core performAction).
    app_switcher: [{ op: "key", key: "TAB", mods: ["GUI"] }],
    volume_up: [{ op: "consumer", usage: "VOL_UP" }], volume_down: [{ op: "consumer", usage: "VOL_DOWN" }],
  },
};
