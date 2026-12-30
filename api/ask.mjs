// Throughline's questions on Vercel. Everything is in throughline/ai/server.mjs.

import { answer } from "../throughline/ai/server.mjs";

export const maxDuration = 120; // a busy AI is asked again, and each try may take 30 seconds
export const GET = (request) => answer(request);
export const POST = (request) => answer(request);
