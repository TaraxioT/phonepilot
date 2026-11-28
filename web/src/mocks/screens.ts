// Simulated phone screens for the dev simulator: small SVG pictures served as frames (GET /api/frames/frames/sim/…).
// Dev only; the frame route in production serves JPEGs from R2.
export type Scene = "home" | "settings" | "battery" | "dnd" | "whatsapp" | "chat" | "notifications" | "lock" | "off";
export const SCENES: Scene[] = ["home", "settings", "battery", "dnd", "whatsapp", "chat", "notifications", "lock", "off"];

/** w×h of the simulated screenshots per phone kind (a 1260×2800 Android, a 1206×2622 iPhone, scaled down). */
export const SCREEN = { android: { w: 450, h: 1000 }, ios: { w: 460, h: 1000 } } as const;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function frame(platform: "ios" | "android", bg: string, body: string, dark = false): string {
  const { w, h } = SCREEN[platform];
  const ink = dark ? "#F1F3F8" : "#111318";
  const bar = `<text x="28" y="44" font-size="22" font-family="system-ui" font-weight="600" fill="${ink}">10:42</text>
    <rect x="${w - 72}" y="28" width="38" height="18" rx="4" fill="none" stroke="${ink}" stroke-width="2"/>
    <rect x="${w - 69}" y="31" width="26" height="12" rx="2" fill="${ink}"/>
    ${platform === "ios" ? `<rect x="${w / 2 - 62}" y="16" width="124" height="36" rx="18" fill="#000"/>` : `<circle cx="${w / 2}" cy="34" r="9" fill="#000"/>`}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${bg}"/>${bar}${body}</svg>`;
}

function list(rows: string[], top: number, opts: { highlight?: number; w: number } = { w: 450 }) {
  return rows.map((r, i) => {
    const y = top + i * 86;
    const hl = opts.highlight === i ? `<rect x="16" y="${y - 8}" width="${opts.w - 32}" height="76" rx="14" fill="#DCE5FF"/>` : "";
    return `${hl}<rect x="32" y="${y + 6}" width="48" height="48" rx="12" fill="${["#2563EB", "#2BD576", "#F2B632", "#A855F7", "#FF5A5F", "#22D3EE"][i % 6]}"/>
      <text x="100" y="${y + 38}" font-size="26" font-family="system-ui" fill="#111318">${esc(r)}</text>`;
  }).join("");
}

export function sceneSvg(scene: Scene, platform: "ios" | "android"): string {
  const { w } = SCREEN[platform];
  switch (scene) {
    case "off":
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="1000" viewBox="0 0 ${w} 1000"><rect width="${w}" height="1000" fill="#000"/></svg>`;
    case "home": {
      const apps = ["Phone", "WhatsApp", "Camera", "Photos", "Settings", "Clock", "Maps", "Mail", "Music", "Notes", "Weather", "Files"];
      const icons = apps.map((a, i) => {
        const x = 40 + (i % 4) * ((w - 80) / 4) + 6;
        const y = 210 + Math.floor(i / 4) * 150;
        return `<rect x="${x}" y="${y}" width="78" height="78" rx="22" fill="${["#2BD576", "#22C55E", "#111318", "#F2B632", "#5D6476", "#111318", "#2563EB", "#2563EB", "#FF5A5F", "#F2B632", "#22D3EE", "#A855F7"][i]}"/>
          <text x="${x + 39}" y="${y + 108}" text-anchor="middle" font-size="18" font-family="system-ui" fill="#fff">${a}</text>`;
      }).join("");
      return frame(platform, "#1f3b73", `<rect y="0" width="${w}" height="1000" fill="url(#g)"/><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1D4FD0"/><stop offset="1" stop-color="#0B0D12"/></linearGradient></defs>
        <text x="${w / 2}" y="140" text-anchor="middle" font-size="64" font-family="system-ui" font-weight="300" fill="#fff">10:42</text>${icons}`, true);
    }
    case "lock":
      return frame(platform, "#0B0D12", `<text x="${w / 2}" y="260" text-anchor="middle" font-size="96" font-family="system-ui" font-weight="200" fill="#F1F3F8">10:42</text>
        <text x="${w / 2}" y="310" text-anchor="middle" font-size="24" font-family="system-ui" fill="#AAB2C3">Saturday 14 November</text>`, true);
    case "settings":
      return frame(platform, "#F3F5F8", `<text x="32" y="140" font-size="44" font-family="system-ui" font-weight="700" fill="#111318">Settings</text>
        ${list(["Wi-Fi", "Bluetooth", "Battery", "Display", "Sound", "Do Not Disturb", "Apps", "About phone"], 200, { highlight: 2, w })}`);
    case "battery":
      return frame(platform, "#F3F5F8", `<text x="32" y="140" font-size="44" font-family="system-ui" font-weight="700" fill="#111318">Battery</text>
        <text x="${w / 2}" y="360" text-anchor="middle" font-size="120" font-family="system-ui" font-weight="700" fill="#111318">82%</text>
        <text x="${w / 2}" y="410" text-anchor="middle" font-size="26" font-family="system-ui" fill="#0A7A3C">Charging · full by 11:20</text>
        <rect x="60" y="470" width="${w - 120}" height="56" rx="14" fill="none" stroke="#111318" stroke-width="4"/>
        <rect x="68" y="478" width="${(w - 136) * 0.82}" height="40" rx="8" fill="#2BD576"/>`);
    case "dnd":
      return frame(platform, "#F3F5F8", `<text x="32" y="140" font-size="44" font-family="system-ui" font-weight="700" fill="#111318">Do Not Disturb</text>
        <rect x="24" y="200" width="${w - 48}" height="96" rx="18" fill="#fff"/>
        <text x="48" y="260" font-size="28" font-family="system-ui" fill="#111318">Do Not Disturb</text>
        <rect x="${w - 130}" y="226" width="80" height="44" rx="22" fill="#2563EB"/><circle cx="${w - 72}" cy="248" r="18" fill="#fff"/>
        <text x="48" y="360" font-size="22" font-family="system-ui" fill="#4A5061">On until you turn it off</text>`);
    case "whatsapp":
      return frame(platform, "#FFFFFF", `<rect y="70" width="${w}" height="110" fill="#0A7A3C"/>
        <text x="32" y="140" font-size="40" font-family="system-ui" font-weight="700" fill="#fff">WhatsApp</text>
        ${list(["Mum", "Football group", "Priya", "Work", "Dad", "Sam"], 220, { w })}`);
    case "chat":
      return frame(platform, "#ECE5DD", `<rect y="70" width="${w}" height="110" fill="#0A7A3C"/>
        <text x="32" y="140" font-size="36" font-family="system-ui" font-weight="700" fill="#fff">Mum</text>
        <rect x="24" y="240" width="300" height="72" rx="18" fill="#fff"/><text x="44" y="285" font-size="24" font-family="system-ui" fill="#111318">Are you coming Sunday?</text>
        <rect x="${w - 324}" y="340" width="300" height="72" rx="18" fill="#DCF8C6"/><text x="${w - 304}" y="385" font-size="24" font-family="system-ui" fill="#111318">Yes, around 1pm 🙂</text>
        <rect x="16" y="900" width="${w - 32}" height="64" rx="32" fill="#fff"/><text x="44" y="942" font-size="24" font-family="system-ui" fill="#5D6476">Message</text>`);
    case "notifications":
      return frame(platform, "#10131A", `<text x="32" y="140" font-size="36" font-family="system-ui" font-weight="700" fill="#F1F3F8">Notifications</text>
        <rect x="24" y="190" width="${w - 48}" height="120" rx="20" fill="#1C2849"/>
        <text x="48" y="240" font-size="24" font-family="system-ui" font-weight="700" fill="#F1F3F8">Royal Mail</text>
        <text x="48" y="280" font-size="22" font-family="system-ui" fill="#AAB2C3">Your parcel arrives today 9–11</text>
        <rect x="24" y="330" width="${w - 48}" height="120" rx="20" fill="#1C2849"/>
        <text x="48" y="380" font-size="24" font-family="system-ui" font-weight="700" fill="#F1F3F8">Calendar</text>
        <text x="48" y="420" font-size="22" font-family="system-ui" fill="#AAB2C3">Dentist at 3pm</text>`, true);
  }
}

/** frames/sim/<platform>/<scene>/<n>.svg */
export const sceneKey = (platform: "ios" | "android", scene: Scene, n: number) => `frames/sim/${platform}/${scene}/${n}.svg`;

export function parseSceneKey(path: string): { platform: "ios" | "android"; scene: Scene } | null {
  const m = /frames\/sim\/(ios|android)\/([a-z]+)\/\d+\.svg$/.exec(path);
  if (!m || !SCENES.includes(m[2] as Scene)) return null;
  return { platform: m[1] as "ios" | "android", scene: m[2] as Scene };
}

/** Where the home screen's app icons are (the same grid sceneSvg draws), for the simulated phone's taps. */
export const HOME_APPS = ["Phone", "WhatsApp", "Camera", "Photos", "Settings", "Clock", "Maps", "Mail", "Music", "Notes", "Weather", "Files"];
export function homeAppAt(platform: "ios" | "android", x: number, y: number): string | null {
  const { w, h } = SCREEN[platform];
  const px = x * w;
  const py = y * h;
  const step = (w - 80) / 4;
  const col = Math.floor((px - 40) / step);
  const row = Math.floor((py - 210) / 150);
  if (col < 0 || col > 3 || row < 0 || row > 2) return null;
  const ix = 40 + col * step + 6;
  const iy = 210 + row * 150;
  if (px < ix - 10 || px > ix + 88 || py < iy - 10 || py > iy + 120) return null;
  return HOME_APPS[row * 4 + col] ?? null;
}
/** The list row (sceneSvg list()) at y, or null. */
export function listRowAt(platform: "ios" | "android", y: number, top: number): number | null {
  const py = y * SCREEN[platform].h;
  const i = Math.floor((py - top + 8) / 86);
  return i >= 0 && py >= top - 8 ? i : null;
}

/**
 * The live screen of a simulated phone: its scene, what was typed (dots on the lock screen, text in the chat's field)
 * and the last touch as a faint ring or line, as a real phone's "show touches" would.
 */
export function liveSvg(scene: Scene, platform: "ios" | "android", o: { typed?: string; touch?: { x: number; y: number; x2?: number; y2?: number } }): string {
  const { w, h } = SCREEN[platform];
  const svg = sceneSvg(scene, platform);
  let extra = "";
  if (scene === "lock") {
    extra += `<text x="${w / 2}" y="900" text-anchor="middle" font-size="22" font-family="system-ui" fill="#AAB2C3">Swipe up or type the code</text>`;
    const n = Math.min(8, o.typed?.length ?? 0);
    for (let i = 0; i < n; i++) extra += `<circle cx="${w / 2 - (n - 1) * 14 + i * 28}" cy="420" r="9" fill="#F1F3F8"/>`;
  }
  if (scene === "chat" && o.typed) {
    extra += `<rect x="16" y="900" width="${w - 32}" height="64" rx="32" fill="#fff"/><text x="44" y="942" font-size="24" font-family="system-ui" fill="#111318">${esc(o.typed.slice(-28))}</text>`;
  }
  const t = o.touch;
  if (t && scene !== "off") {
    extra += t.x2 !== undefined && t.y2 !== undefined
      ? `<line x1="${t.x * w}" y1="${t.y * h}" x2="${t.x2 * w}" y2="${t.y2 * h}" stroke="#ffffff" stroke-opacity="0.55" stroke-width="10" stroke-linecap="round"/>`
      : `<circle cx="${t.x * w}" cy="${t.y * h}" r="22" fill="#ffffff" fill-opacity="0.35" stroke="#ffffff" stroke-opacity="0.7" stroke-width="3"/>`;
  }
  return extra ? svg.replace(/<\/svg>$/, `${extra}</svg>`) : svg;
}
