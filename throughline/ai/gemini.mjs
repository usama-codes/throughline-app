// The one place that talks to an AI model.

const MODEL = "gemini-3.5-flash-lite";
const ADDRESS = "https://generativelanguage.googleapis.com/v1beta/interactions";
const SECONDS = 30;
const RETRY_AFTER = 1000;

// The AI could not be asked. The message is safe to show to anyone.
export class CannotAsk extends Error {}

// A function that sends a prompt and gives the reply, as JSON text in the shape of *schema*.
export function gemini(key, { send = fetch, pause = RETRY_AFTER, log = console.error } = {}) {
  return async (prompt, schema, thinking = "minimal") => {
    const once = () => request(prompt, schema, thinking).catch((error) => ({ status: 0, text: String(error?.name) }));
    let reply = await once();
    if (reply.status >= 500) {
      await new Promise((resolve) => setTimeout(resolve, pause));
      reply = await once();
    }
    const { status, text } = reply;
    if (status === 200) return outputOf(text);
    log(`Gemini did not answer: ${status} ${text.slice(0, 300)}`);
    if (status === 429 && /per.?day/i.test(text))
      throw new CannotAsk("The AI has reached its limit for today. Everything that does not need it still works.");
    if (status === 429) throw new CannotAsk("The AI has reached its limit. Try again in a minute.");
    if (status >= 500) throw new CannotAsk("The AI is busy right now. Try again in a moment.");
    if (text === "TimeoutError") throw new CannotAsk("The AI took too long to answer. Try again in a moment.");
    throw new CannotAsk("The AI could not answer. Try again in a moment.");
  };

  async function request(input, schema, thinking) {
    const response = await send(ADDRESS, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        model: MODEL,
        input,
        store: false,
        response_format: { type: "text", mime_type: "application/json", schema },
        generation_config: { thinking_level: thinking },
      }),
      signal: AbortSignal.timeout(SECONDS * 1000),
    });
    return { status: response.status, text: await response.text() };
  }
}

function outputOf(text) {
  try {
    const last = JSON.parse(text).steps.findLast((step) => step.type === "model_output");
    return last.content.map((part) => part.text || "").join("");
  } catch {
    return ""; // Read as an answer that makes no sense, by whoever asked.
  }
}
