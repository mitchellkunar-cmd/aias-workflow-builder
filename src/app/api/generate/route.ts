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

// Workflow JSON runs long. Sonnet 5 and Opus 4.8 allow far more than this;
// Haiku 4.5 has a lower output ceiling, so it keeps the smaller budget.
const MAX_TOKENS: Record<string, number> = {
  "claude-opus-4-8": 64000,
  "claude-sonnet-5": 64000,
  "claude-haiku-4-5": 32000,
};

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
            max_tokens: MAX_TOKENS[model] ?? 32000,
            system: [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }],
            messages: formattedMessages,
            // Adaptive thinking is on by default and its tokens count against
            // max_tokens, but we only forward text_delta events — so reasoning
            // silently consumed most of the budget and the JSON was truncated
            // mid-object. Low effort keeps the budget on the workflow itself.
            // Cast: @anthropic-ai/sdk 0.39 predates output_config and doesn't
            // type it. The field is still sent, and the API honours it.
            ...({ output_config: { effort: "low" } } as object),
          } as Parameters<typeof anthropic.messages.stream>[0]);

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

          // A truncated response never closes its ``` fence, so the JSON panel
          // silently finds nothing and reads "No workflow generated yet" —
          // indistinguishable from never having run. Say so explicitly.
          if (finalMessage.stop_reason === "max_tokens") {
            const truncated = JSON.stringify({
              error:
                "Output was cut off at the token limit, so the workflow JSON is incomplete. " +
                "Shorten the prompt — paste only the build instructions, not the full ideation write-up — and try again.",
            });
            controller.enqueue(encoder.encode(`data: ${truncated}\n\n`));
          }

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
