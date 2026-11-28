// Test double for HubClient. Exported as "@phonepilot/core/testing" so lanes A and R share one fake.
import {
  type A11yNode, CommandInput, type DeviceAck, type DeviceCommand, type Frame, type FrameOptions, type HubClient, HubError, type OcrBox, type TreeOptions,
  type TreeSnapshot, type WaitTextInput, type WaitTextResult,
} from "@phonepilot/contracts";
import { normalizeText } from "./findText.js";

export interface FrameSpec {
  w?: number;
  h?: number;
  ocr?: OcrBox[];
  a11y?: A11yNode[];
  /** The image is blank because the foreground app hides itself from screen sharing. */
  hidden?: boolean;
  fg?: string;
}

/** Builds an OCR box; defaults put it near the top-left corner. */
export function box(text: string, x = 0.1, y = 0.1, w = 0.2, h = 0.04, conf = 0.99): OcrBox {
  return { text, x, y, w, h, conf };
}

let nodeSeq = 0;
/** Builds an accessibility node; `text` may be omitted to give only a content description. */
export function node(text: string | undefined, x = 0.1, y = 0.1, w = 0.2, h = 0.04, extra: Partial<A11yNode> = {}): A11yNode {
  nodeSeq += 1;
  return { id: `n${nodeSeq}`, ...(text !== undefined ? { text } : {}), cls: "android.widget.TextView", clickable: false, editable: false, x, y, w, h, ...extra };
}

let frameSeq = 0;
export function makeFrame(spec: FrameSpec = {}): Frame {
  frameSeq += 1;
  return {
    ts: Date.now(), w: spec.w ?? 1080, h: spec.h ?? 2340, ocr: spec.ocr ?? [], frameKey: `fake/${frameSeq}.jpg`, jpeg: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    ...(spec.a11y ? { a11y: spec.a11y } : {}), ...(spec.hidden !== undefined ? { hidden: spec.hidden } : {}), ...(spec.fg ? { fg: spec.fg } : {}),
  };
}

export interface TreeSpec {
  w?: number;
  h?: number;
  a11y?: A11yNode[];
  fg?: string;
  settled?: boolean;
}

export function makeTree(spec: TreeSpec = {}): TreeSnapshot {
  return { ts: Date.now(), w: spec.w ?? 1080, h: spec.h ?? 2340, a11y: spec.a11y ?? [], settled: spec.settled ?? true, ...(spec.fg ? { fg: spec.fg } : {}) };
}

/** The phone's WaitRequest match: a node's text or description contains `text` (case-insensitive, whitespace collapsed). */
export function treeHasText(tree: TreeSnapshot, text: string): boolean {
  const q = normalizeText(text);
  return tree.a11y.some((n) => [n.text, n.desc].some((l) => l !== undefined && normalizeText(l).includes(q)));
}

export type FakeCall =
  | { kind: "cmd"; cmd: DeviceCommand; runId?: string }
  | { kind: "frame"; opts: Partial<FrameOptions> & { runId?: string } }
  | { kind: "clipboard"; text: string }
  | { kind: "tree"; opts: Partial<TreeOptions> & { runId?: string } }
  | { kind: "wait"; req: WaitTextInput }
  | { kind: "screenshot"; runId?: string }
  | { kind: "launch"; name: string; runId?: string };

/** An app the fake phone can open: its launcher label and package. */
export interface FakeApp { label: string; pkg: string }

/**
 * The phone's launch match (contracts LaunchRequest): the package name, else the label case-insensitively — exact, then
 * prefix, then contains. Several equally good label matches are ambiguous.
 */
export function matchApp(apps: FakeApp[], name: string): { app: FakeApp } | { err: "not_found" } | { err: "ambiguous"; candidates: FakeApp[] } {
  const q = normalizeText(name);
  const byPkg = apps.find((a) => a.pkg.toLowerCase() === name.trim().toLowerCase());
  if (byPkg) return { app: byPkg };
  for (const test of [(l: string) => l === q, (l: string) => l.startsWith(q), (l: string) => l.includes(q)]) {
    const hits = apps.filter((a) => test(normalizeText(a.label)));
    if (hits.length === 1) return { app: hits[0]! };
    if (hits.length > 1) return { err: "ambiguous", candidates: hits };
  }
  return { err: "not_found" };
}

type TreeEntry = TreeSpec | TreeSnapshot | Error;
const isSnapshot = (e: TreeSpec | TreeSnapshot): e is TreeSnapshot => "ts" in e;

/**
 * Records every call. Frames come from a script: each getFrame takes the next entry, and the last entry repeats.
 * An entry may be an Error to reject with (e.g. new HubError("phone_offline")).
 *
 * By default the fake is a phone without UI events (iOS, or Android with the accessibility service off): getTree,
 * waitText, saveScreenshot and launchApp are absent, exactly as before. useTrees() adds getTree/waitText (an Android phone
 * with events); useScreenshots() adds saveScreenshot; useLaunch() adds launchApp.
 */
export class FakeHub implements HubClient {
  readonly calls: FakeCall[] = [];
  frames: (FrameSpec | Frame | Error)[] = [{}];
  /** Return a custom ack or throw for a command; default acks ok. */
  onCommand: (cmd: DeviceCommand) => Partial<DeviceAck> | Error | void = () => {};
  clipboardError: Error | null = null;
  private frameIdx = 0;

  constructor(frames?: (FrameSpec | Frame | Error)[]) {
    if (frames) this.frames = frames;
  }

  get commands(): DeviceCommand[] {
    return this.calls.flatMap((c) => (c.kind === "cmd" ? [c.cmd] : []));
  }

  async sendCommand(input: Parameters<HubClient["sendCommand"]>[0]): Promise<DeviceAck> {
    const { cmd, runId } = CommandInput.parse(input);
    this.calls.push({ kind: "cmd", cmd, ...(runId !== undefined ? { runId } : {}) });
    const r = this.onCommand(cmd);
    if (r instanceof Error) throw r;
    return { t: "ack", id: `ACK${String(this.calls.length).padStart(23, "0")}`, ok: true, durMs: 0, ...(r ?? {}) };
  }

  async getFrame(opts: Partial<FrameOptions> & { runId?: string }): Promise<Frame> {
    this.calls.push({ kind: "frame", opts });
    const entry = this.frames[Math.min(this.frameIdx, this.frames.length - 1)];
    this.frameIdx += 1;
    if (entry instanceof Error) throw entry;
    if (entry && "frameKey" in entry) return entry;
    return makeFrame(entry);
  }

  async setClipboard(text: string): Promise<void> {
    this.calls.push({ kind: "clipboard", text });
    if (this.clipboardError) throw this.clipboardError;
  }

  getTree?: (opts: Partial<TreeOptions> & { runId?: string }) => Promise<TreeSnapshot>;
  waitText?: (req: WaitTextInput) => Promise<WaitTextResult>;
  saveScreenshot?: (opts?: { runId?: string }) => Promise<{ name: string }>;
  launchApp?: (input: { name: string; runId?: string }) => Promise<{ pkg: string; label: string }>;
  /** Tree script, as `frames`: getTree takes the next entry and the last one repeats. */
  trees: TreeEntry[] = [];
  private treeIdx = 0;

  /**
   * Makes this an Android phone with UI events. getTree takes the next tree. waitText scans forward from the current
   * tree for the first one that satisfies the request (as if accessibility events delivered them) and stops there; when
   * none does it answers hit: false with the last tree. Pass an Error (e.g. HubError unsupported_on_platform) as the only
   * entry to make both methods reject with it.
   */
  useTrees(trees: TreeEntry[] = [{}]): this {
    this.trees = trees;
    this.treeIdx = 0;
    this.getTree = async (opts) => {
      this.calls.push({ kind: "tree", opts });
      const entry = this.trees[Math.min(this.treeIdx, this.trees.length - 1)];
      this.treeIdx += 1;
      return this.toTree(entry);
    };
    this.waitText = async (req) => {
      this.calls.push({ kind: "wait", req });
      const last = this.trees.length - 1;
      for (let i = Math.min(this.treeIdx, last); i <= last; i++) {
        const tree = this.toTree(this.trees[i]);
        if (treeHasText(tree, req.text) !== (req.absent ?? false)) {
          this.treeIdx = i + 1;
          return { hit: true, tree };
        }
      }
      this.treeIdx = last + 1;
      return { hit: false, tree: this.toTree(this.trees[last]) };
    };
    return this;
  }

  /** Adds saveScreenshot: resolves with { name }, or rejects when given an Error. */
  useScreenshots(result: string | Error = "Screenshot_20261114_120000.png"): this {
    this.saveScreenshot = async (opts) => {
      this.calls.push({ kind: "screenshot", ...(opts?.runId !== undefined ? { runId: opts.runId } : {}) });
      if (result instanceof Error) throw result;
      return { name: result };
    };
    return this;
  }

  /**
   * Adds launchApp. With a list of apps it answers like the phone and the DeviceHub: the matched app, not_found, or
   * bad_request listing the candidates as "Label (pkg)". An Error rejects every launch with it.
   */
  useLaunch(apps: FakeApp[] | Error = [{ label: "WhatsApp", pkg: "com.whatsapp" }]): this {
    this.launchApp = async ({ name, runId }) => {
      this.calls.push({ kind: "launch", name, ...(runId !== undefined ? { runId } : {}) });
      if (apps instanceof Error) throw apps;
      const m = matchApp(apps, name);
      if ("app" in m) return { pkg: m.app.pkg, label: m.app.label };
      if (m.err === "not_found") throw new HubError("not_found", `no app called ${name} on the phone`);
      throw new HubError("bad_request", `several apps match ${name}: ${m.candidates.map((c) => `${c.label} (${c.pkg})`).join(", ")}`);
    };
    return this;
  }

  private toTree(entry: TreeEntry | undefined): TreeSnapshot {
    if (entry instanceof Error) throw entry;
    if (!entry) throw new HubError("unsupported_on_platform", "no trees scripted");
    return isSnapshot(entry) ? entry : makeTree(entry);
  }
}

/** A sleep that advances a virtual clock instead of waiting. */
export function virtualSleep(): { sleep(ms: number): Promise<void>; slept: number[]; total(): number } {
  const slept: number[] = [];
  return {
    slept,
    async sleep(ms: number) {
      slept.push(ms);
    },
    total: () => slept.reduce((a, b) => a + b, 0),
  };
}
