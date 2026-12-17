import Anthropic from "@anthropic-ai/sdk";
import { buildSystemPrompt } from "@/lib/system-prompt";
import { formatMessages } from "@/lib/format-messages";

const anthropic = new Anthropic();

const VALID_MODELS = [
  "claude-opus-4-8",
  "claude-sonnet-5",
  "claude-haiku-4-5",
];

const DEFAULT_MODEL = "claude-sonnet-5";

// Cost per million tokens (input / output). Standard sticker pricing.
const PRICING: Record<string, { input: number; output: number }> = {
  "claude-opus-4-8": { input: 5, output: 25 },
  "claude-sonnet-5": { input: 3, output: 15 },
  "claude-haiku-4-5": { input: 1, output: 5 },
};

export async function POST(request: Request) {
  const { messages, model: requestedModel } = await request.json();
  // Detect agentic-app intent from the latest user message so buildSystemPrompt can
  // conditionally inject the Agentic Applications contracts (~14K tokens).
  const latestUserMessage = [...messages]
    .reverse()
    .find((m: { role: string; content: string }) => m.role === "user")?.content;
  const systemPrompt = await buildSystemPrompt(latestUserMessage);

  const model = VALID_MODELS.includes(requestedModel)
    ? requestedModel
    : DEFAULT_MODEL;

  const formattedMessages = formatMessages(messages);

  const encoder = new TextEncoder();

  const readable = new ReadableStream({
    async start(controller) {
      let attempt = 0;
      const maxAttempts = 3;

      while (attempt < maxAttempts) {
        try {
          const stream = anthropic.messages.stream({
            model,
            max_tokens: 32000,
            system: [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }],
            messages: formattedMessages,
          });

          for await (const event of stream) {
            if (
              event.type === "content_block_delta" &&
              event.delta.type === "text_delta"
            ) {
              const data = JSON.stringify({ text: event.delta.text });
              controller.enqueue(encoder.encode(`data: ${data}\n\n`));
            }
            if (event.type === "message_stop") {
              // Get final message for usage
            }
          }

          // Get usage from the final message
          const finalMessage = await stream.finalMessage();
          const usage = finalMessage.usage;
          if (usage) {
            const pricing = PRICING[model] || PRICING[DEFAULT_MODEL];
            const inputCost = (usage.input_tokens / 1_000_000) * pricing.input;
            const outputCost = (usage.output_tokens / 1_000_000) * pricing.output;
            const totalCost = inputCost + outputCost;
            const usageData = JSON.stringify({
              usage: {
                inputTokens: usage.input_tokens,
                outputTokens: usage.output_tokens,
                model,
                inputCost: inputCost.toFixed(4),
                outputCost: outputCost.toFixed(4),
                totalCost: totalCost.toFixed(4),
              },
            });
            controller.enqueue(encoder.encode(`data: ${usageData}\n\n`));
          }

          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
          return;
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          const isOverloaded = msg.includes("overloaded") || msg.includes("529") || msg.includes("Overloaded");
          if (isOverloaded && attempt < maxAttempts - 1) {
            attempt++;
            // Tell the client to discard anything streamed so far — the retry
            // re-streams the response from scratch, which would otherwise
            // duplicate any partial text already sent.
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ reset: true })}\n\n`));
            await new Promise((r) => setTimeout(r, 2000 * attempt));
            continue;
          }
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify({ error: msg })}\n\n`)
          );
          controller.close();
          return;
        }
      }
    },
  });

  return new Response(readable, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
