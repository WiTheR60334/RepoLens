import type { AiProvider, EmbedRequest, GenerateRequest } from "@/server/ai/provider";

import { createOfflineProvider } from "./offline-provider";

type Step = { error: unknown } | { text: string } | "offline";

/**
 * A provider whose next generate() answers are scripted (an error, a raw
 * text, or "offline" for the offline provider's answer). Unscripted calls
 * fall back to the offline provider. Records every request.
 */
export function createScriptedProvider() {
  const offline = createOfflineProvider();
  const generateScript: Step[] = [];
  const embedScript: ({ error: unknown } | "offline")[] = [];
  const generated: GenerateRequest[] = [];
  const embedded: EmbedRequest[] = [];
  const provider: AiProvider = {
    name: "scripted",
    async generate(request) {
      generated.push(request);
      const step = generateScript.shift() ?? "offline";
      if (step === "offline") return offline.generate(request);
      if ("error" in step) throw step.error;
      return { text: step.text, inputTokens: 10, outputTokens: 5 };
    },
    async embed(request) {
      embedded.push(request);
      const step = embedScript.shift() ?? "offline";
      if (step !== "offline") throw step.error;
      return offline.embed(request);
    },
  };
  return { provider, generateScript, embedScript, generated, embedded };
}
