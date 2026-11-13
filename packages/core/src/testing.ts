// Test double for HubClient. Exported as "@esp-auto/core/testing" so lanes A and R share one fake.
import { type A11yNode, CommandInput, type DeviceAck, type DeviceCommand, type Frame, type FrameOptions, type HubClient, type OcrBox } from "@esp-auto/contracts";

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

export type FakeCall =
  | { kind: "cmd"; cmd: DeviceCommand; runId?: string }
  | { kind: "frame"; opts: Partial<FrameOptions> & { runId?: string } }
  | { kind: "clipboard"; text: string };

/**
 * Records every call. Frames come from a script: each getFrame takes the next entry, and the last entry repeats.
 * An entry may be an Error to reject with (e.g. new HubError("phone_offline")).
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
