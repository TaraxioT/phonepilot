// Lane C owns this file. Phone app API under /app/* (contracts/src/setup.ts APP_ROUTES); stub until C implements it.
import { type Handler, notImplemented } from "../env.js";

export const handleApp: Handler = async (req) => notImplemented(`app route ${new URL(req.url).pathname}`);
