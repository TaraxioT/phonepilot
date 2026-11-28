// The phone apps: built from source with the person's own signing, pointed at their hub, installed over USB.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { hubUrl, saveConfig } from "../config.ts";
import { androidSdk } from "../doctor.ts";
import { run, which } from "../exec.ts";
import { spin, streamed } from "../tasks.ts";
import { code, guard, link, p, pc, UserError } from "../ui.ts";
import { reverseDomainPrefix } from "../wranglerConfig.ts";
import { redeploy, type Ctx } from "./hub.ts";

function hubHost(ctx: Ctx): string {
  const url = hubUrl(ctx.cfg);
  if (!url) throw new UserError("Set up the hub first: the app needs its address.", "Run `phonepilot setup` and pick the hub.");
  return new URL(url).hostname;
}

/** The hub serves the apps' link files (apple-app-site-association, assetlinks.json) from its settings. */
async function offerRedeploy(ctx: Ctx, what: string): Promise<void> {
  if (!ctx.cfg.hub) return;
  const go = guard(await p.confirm({ message: `Update the hub so links open the ${what} app? (a quick redeploy)`, initialValue: true }));
  if (go) await redeploy(ctx);
}

// ── iPhone ────────────────────────────────────────────────────────────────────

interface IosDevice { id: string; udid: string; name: string; model: string }

async function iosDevices(): Promise<IosDevice[]> {
  const dir = mkdtempSync(join(tmpdir(), "phonepilot-"));
  const out = join(dir, "devices.json");
  try {
    await run("xcrun", ["devicectl", "list", "devices", "--json-output", out]);
    if (!existsSync(out)) return [];
    const d = JSON.parse(readFileSync(out, "utf8")) as { result?: { devices?: any[] } };
    return (d.result?.devices ?? [])
      .filter((x) => x.hardwareProperties?.platform === "iOS" && x.hardwareProperties?.udid && x.hardwareProperties?.reality !== "simulated")
      .map((x) => ({ id: x.identifier, udid: x.hardwareProperties.udid, name: x.deviceProperties?.name ?? "iPhone", model: x.hardwareProperties?.marketingName ?? "" }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function setupIphone(ctx: Ctx): Promise<void> {
  if (platform() !== "darwin") throw new UserError("The iPhone app is built with Xcode, so this step needs a Mac.");
  if (!which("xcodebuild")) throw new UserError("Xcode isn't installed.", "Install Xcode from the Mac App Store, open it once, then run `phonepilot iphone`.");
  const host = hubHost(ctx);
  p.note(
    [
      "The iPhone app shares the screen with your hub (a ReplayKit broadcast) and links the",
      "phone to its Keyboard. You build it yourself, signed with your own Apple account.",
      "",
      `${pc.dim("Find your Team ID:")} Xcode → Settings → Accounts, or ${link("https://developer.apple.com/account")} → Membership.`,
    ].join("\n"),
    "iPhone app",
  );
  const teamId = guard(await p.text({
    message: "Apple Team ID",
    placeholder: ctx.cfg.apple?.teamId ?? "ABCDE12345",
    defaultValue: ctx.cfg.apple?.teamId,
    validate: (v) => (/^[A-Z0-9]{10}$/.test((v || ctx.cfg.apple?.teamId || "").trim()) ? undefined : "10 letters and digits"),
  })).trim() || ctx.cfg.apple!.teamId;
  const defaultPrefix = ctx.cfg.apple?.bundlePrefix ?? reverseDomainPrefix(host);
  const bundlePrefix = guard(await p.text({
    message: "Bundle ID prefix (must be yours: reverse domain)",
    placeholder: defaultPrefix,
    defaultValue: defaultPrefix,
    validate: (v) => (/^[a-zA-Z][a-zA-Z0-9-]*(\.[a-zA-Z0-9-]+)+$/.test((v || defaultPrefix).trim()) ? undefined : "Like com.example.phonepilot"),
  })).trim() || defaultPrefix;
  const paid = guard(await p.select({
    message: "Is that team in the paid Apple Developer Program?",
    options: [
      { value: true, label: "Yes", hint: "pairing links open the app directly (Associated Domains)" },
      { value: false, label: "No, a free personal team", hint: "works; you open pairing links in the app by hand, and the build expires after 7 days" },
    ],
  }));
  ctx.cfg.apple = { teamId, bundlePrefix };
  saveConfig(ctx.root, ctx.cfg);

  const ios = join(ctx.root, "apps", "ios");
  mkdirSync(join(ios, "Config"), { recursive: true });
  writeFileSync(join(ios, "Config", "Local.xcconfig"), [
    "// Written by `phonepilot iphone`. Your own signing and hub; git-ignored.",
    `DEVELOPMENT_TEAM = ${teamId}`,
    `PP_BUNDLE_PREFIX = ${bundlePrefix}`,
    `PP_HUB_HOST = ${host}`,
    "",
  ].join("\n"));
  if (!which("xcodegen")) {
    if (!which("brew")) throw new UserError("XcodeGen is needed to make the Xcode project.", "Install it: https://github.com/yonaskolb/XcodeGen");
    await streamed("Installing XcodeGen", (onLine) => run("brew", ["install", "xcodegen"], { onLine }), "XcodeGen installed");
  }
  await streamed("Generating the Xcode project", (onLine) => run("xcodegen", ["generate"], { cwd: ios, onLine }), "Xcode project ready");

  let devices = await spin("Looking for iPhones connected to this Mac", iosDevices, (d) => `${d.length} iPhone${d.length === 1 ? "" : "s"} found`);
  while (!devices.length) {
    const again = guard(await p.select({
      message: "Connect the iPhone with a cable, unlock it, and tap Trust. Developer Mode must be on (Settings → Privacy & Security).",
      options: [{ value: "again", label: "Look again" }, { value: "stop", label: "Stop here" }],
    }));
    if (again === "stop") return;
    devices = await iosDevices();
  }
  const udid = devices.length === 1 ? devices[0]!.udid : guard(await p.select({ message: "Which iPhone?", options: devices.map((d) => ({ value: d.udid, label: d.name, hint: d.model })) }));
  const device = devices.find((d) => d.udid === udid)!;

  const derived = join(ios, "build", "DerivedData");
  const args = ["-project", "PhoneBridge.xcodeproj", "-scheme", "PhoneBridge", "-configuration", "Debug", "-destination", `id=${udid}`, "-derivedDataPath", derived, "-allowProvisioningUpdates"];
  if (!paid) args.push("CODE_SIGN_ENTITLEMENTS=PhoneBridge/PhoneBridge-NoLinks.entitlements");
  await streamed("Building the iPhone app (signing may ask for your Mac password once)", (onLine) => run("xcodebuild", [...args, "build"], { cwd: ios, onLine }), "iPhone app built");
  const products = join(derived, "Build", "Products", "Debug-iphoneos");
  const app = readdirSync(products).find((f) => f.endsWith(".app"));
  if (!app) throw new UserError("The build finished but no .app was found.", products);
  await streamed(`Installing on ${device.name}`, (onLine) => run("xcrun", ["devicectl", "device", "install", "app", "--device", device.id, join(products, app)], { onLine }), `Installed on ${device.name}`);
  p.note(
    [
      `On the iPhone: Settings → General → VPN & Device Management → trust your developer account (first time only).`,
      `Then on the website: ${pc.bold("Add phone")} and scan the code with the iPhone's camera.`,
    ].join("\n"),
    "Next",
  );
  if (paid) await offerRedeploy(ctx, "iPhone");
}

// ── Android ───────────────────────────────────────────────────────────────────

async function debugCertSha256(): Promise<string | null> {
  const ks = join(homedir(), ".android", "debug.keystore");
  if (!existsSync(ks) || !which("keytool")) return null;
  const r = await run("keytool", ["-list", "-v", "-keystore", ks, "-storepass", "android", "-alias", "androiddebugkey"]);
  return /SHA256:\s*([0-9A-F:]{95})/i.exec(r.stdout)?.[1]?.toUpperCase() ?? null;
}

async function adbDevices(adb: string): Promise<{ serial: string; model: string }[]> {
  const r = await run(adb, ["devices", "-l"]);
  return r.stdout.split("\n").slice(1).map((l) => l.trim()).filter((l) => /\sdevice\s/.test(l)).map((l) => ({ serial: l.split(/\s+/)[0]!, model: /model:(\S+)/.exec(l)?.[1]?.replace(/_/g, " ") ?? "" }));
}

export async function setupAndroid(ctx: Ctx): Promise<void> {
  const host = hubHost(ctx);
  const sdk = androidSdk();
  if (!sdk) throw new UserError("The Android SDK wasn't found.", "Install Android Studio (or the command-line tools), or set ANDROID_HOME, then run `phonepilot android`.");
  if (!which("java")) throw new UserError("Java 17 or newer is needed to build the Android app.", platform() === "darwin" ? "brew install openjdk@21" : "Install a JDK 17+ with your package manager.");
  const android = join(ctx.root, "apps", "android");
  const localProps = join(android, "local.properties");
  const props = existsSync(localProps) ? readFileSync(localProps, "utf8") : "";
  if (!/^sdk\.dir=/m.test(props)) writeFileSync(localProps, `${props}${props && !props.endsWith("\n") ? "\n" : ""}sdk.dir=${sdk}\n`);
  const defaultId = ctx.cfg.android?.applicationId ?? reverseDomainPrefix(host);
  const applicationId = guard(await p.text({
    message: "Android application ID",
    placeholder: defaultId,
    defaultValue: defaultId,
    validate: (v) => (/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test((v || defaultId).trim()) ? undefined : "Like com.example.phonepilot"),
  })).trim() || defaultId;

  await streamed(
    "Building the Android app (the first build downloads Gradle, a few minutes)",
    (onLine) => run("./gradlew", [":app:assembleDebug", `-Pphonepilot.applicationId=${applicationId}`, `-Pphonepilot.hubHost=${host}`, "--console=plain"], { cwd: android, onLine, env: { ANDROID_HOME: sdk } }),
    "Android app built",
  );
  const apk = join(android, "app", "build", "outputs", "apk", "debug", "app-debug.apk");
  const cert = await debugCertSha256();
  ctx.cfg.android = { applicationId, certSha256: cert ? [cert] : ctx.cfg.android?.certSha256 ?? [] };
  saveConfig(ctx.root, ctx.cfg);

  const adb = join(sdk, "platform-tools", "adb");
  let devices = await adbDevices(adb);
  while (!devices.length) {
    const again = guard(await p.select({
      message: "Connect the phone with a cable and allow USB debugging (Settings → Developer options).",
      options: [{ value: "again", label: "Look again" }, { value: "apk", label: `Skip: I'll install the APK myself` }],
    }));
    if (again === "apk") {
      p.log.info(`APK: ${code(apk)}`);
      await offerRedeploy(ctx, "Android");
      return;
    }
    devices = await adbDevices(adb);
  }
  const serial = devices.length === 1 ? devices[0]!.serial : guard(await p.select({ message: "Which phone?", options: devices.map((d) => ({ value: d.serial, label: d.model || d.serial, hint: d.serial })) }));
  await streamed("Installing on the phone", (onLine) => run(adb, ["-s", serial, "install", "-r", apk], { onLine }), "Installed");
  p.note(`Open ${pc.bold("Phonepilot")} on the phone, then on the website: ${pc.bold("Add phone")} and scan the code.`, "Next");
  await offerRedeploy(ctx, "Android");
}
