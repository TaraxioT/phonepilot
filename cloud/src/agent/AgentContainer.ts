// Lane A. Runs the Agent SDK server image (agent/Dockerfile), one per rig.
import { Container } from "@cloudflare/containers";
import type { Env } from "../env.js";

export class AgentContainer extends Container<Env> {
  override defaultPort = 8080;
  override sleepAfter = "10m";
}
