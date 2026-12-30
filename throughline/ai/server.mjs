// The only part of Throughline that needs a server, because the Gemini key must stay secret. `api/ask.mjs` runs it on
// Vercel and `cli/codeflow.mjs` runs it on your own computer.
//
// It builds the prompts itself from checked, limited input, so it cannot be used as a free way to send Gemini anything.
// It keeps nothing.

import { explain } from "./explain.mjs";
import { CannotAsk, gemini } from "./gemini.mjs";
import * as limits from "./limits.mjs";
import { pick } from "./pick.mjs";

const LARGEST_BODY = 2_000_000; // characters, before the finer checks below

class Refused extends Error {}

// GET says whether questions can be asked here. POST asks one: { kind: "pick" | "explain", question, ... }.
export async function answer(request, { key = process.env.GEMINI_API_KEY, ask = key && gemini(key) } = {}) {
  if (request.method === "GET") return reply(200, { ready: Boolean(ask) });
  if (request.method !== "POST") return reply(405, { error: "Send a question with POST." });
  if (!isFromHere(request)) return reply(403, { error: "Questions can only be asked from Throughline's own page." });
  if (!ask) return reply(503, { error: "This copy of Throughline has no Gemini key, so it cannot answer questions." });
  try {
    const asked = await read(request);
    const work = { pick: () => pick(listsIn(asked), ask), explain: () => explain(codeIn(asked), ask) };
    if (!Object.hasOwn(work, asked.kind)) throw new Refused("Unknown kind of question.");
    return reply(200, await work[asked.kind]());
  } catch (error) {
    if (error instanceof Refused) return reply(422, { error: error.message });
    if (error instanceof CannotAsk) return reply(503, { error: error.message });
    console.error("A question failed:", error);
    return reply(500, { error: "Something went wrong on our side. Try again." });
  }
}

const reply = (status, body) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

// Browsers always send Origin with a POST, so another site's page cannot spend this server's allowance.
function isFromHere(request) {
  try {
    return new URL(request.headers.get("origin")).host === request.headers.get("host");
  } catch {
    return false;
  }
}

async function read(request) {
  if (Number(request.headers.get("content-length")) > LARGEST_BODY) throw new Refused("That is too much to send.");
  const text = await request.text();
  if (text.length > LARGEST_BODY) throw new Refused("That is too much to send.");
  let asked;
  try {
    asked = JSON.parse(text);
  } catch {
    throw new Refused("The question could not be read.");
  }
  const question = typeof asked?.question === "string" ? asked.question.trim() : "";
  if (!question || question.length > limits.LONGEST_QUESTION)
    throw new Refused(`Ask a question of up to ${limits.LONGEST_QUESTION} characters.`);
  return { ...asked, question };
}

const isText = (value) => typeof value === "string";
const need = (isFine, message) => {
  if (!isFine) throw new Refused(message);
};

function listsIn({ question, actions, files }) {
  need(Array.isArray(files) && files.every(isText), "The list of files could not be read.");
  need(Array.isArray(actions) && actions.every((a) => a && typeof a === "object"), "The actions could not be read.");
  const size = JSON.stringify([actions, files]).length;
  need(size <= limits.LONGEST_LIST, "This repo has too many files to ask about as a whole. Open a file and ask there.");
  return { question, actions, files };
}

function codeIn({ question, file, line, code }) {
  const isPart = (part) =>
    isText(part?.file) &&
    isText(part.why) &&
    Number.isInteger(part.start) &&
    Array.isArray(part.lines) &&
    part.lines.every(isText);
  need(Array.isArray(code) && code.length && code.every(isPart), "The code could not be read.");
  const lines = code.flatMap((part) => part.lines);
  need(
    lines.length <= limits.MOST_LINES && lines.join("\n").length <= limits.LONGEST_CODE,
    "That is too much code for one question.",
  );
  need((file == null || isText(file)) && (line == null || Number.isInteger(line)), "The place could not be read.");
  return { question, file, line, code };
}
