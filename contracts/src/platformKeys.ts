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
    app_switcher: [{ op: "key", key: "TAB", mods: ["GUI"] }], search: [{ op: "consumer", usage: "SEARCH" }],
    volume_up: [{ op: "consumer", usage: "VOL_UP" }], volume_down: [{ op: "consumer", usage: "VOL_DOWN" }],
  },
};
