/**
 * AI provider abstraction.
 *
 * Providers:
 *  - local-rules (default): deterministic, offline heuristics. No network,
 *    no data leaves the device/server. Always available.
 *  - openai-compatible: optional external service configured via
 *    AI_BASE_URL / AI_API_KEY / AI_MODEL. Only used when explicitly set.
 *  - k3-sidecar: optional local Kimi K3 inference via the kimi-k3-in-c
 *    engine running on a workstation/server (see services/k3-sidecar).
 *    The 2.78T-parameter model (1.56 TB checkpoint) cannot run on a phone;
 *    the sidecar pattern is the honest integration path.
 *
 * AI never performs sensitive actions automatically: every endpoint returns
 * a draft/suggestion that the client must confirm.
 */

export interface AiProvider {
  name: string;
  available: boolean;
  complete(prompt: string, system?: string): Promise<string>;
}

function localRulesComplete(prompt: string): string {
  const text = prompt.trim();
  // Deterministic offline heuristics — intentionally simple and honest.
  const lower = text.toLowerCase();
  let priority = "medium";
  if (/(urgent|critical|asap|emergency|immediately)/.test(lower)) priority = "urgent";
  else if (/(high|important|soon)/.test(lower)) priority = "high";
  else if (/(low|whenever|nice to have)/.test(lower)) priority = "low";
  const dueMatch = text.match(/(today|tomorrow|next week|next month|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d{2}-\d{2})/i);
  const title = text.replace(/\s+/g, " ").slice(0, 120);
  return JSON.stringify({ title, priority, dueHint: dueMatch ? dueMatch[1] : null, source: "local-rules" });
}

class LocalRulesProvider implements AiProvider {
  name = "local-rules";
  available = true;
  async complete(prompt: string): Promise<string> {
    return localRulesComplete(prompt);
  }
}

class OpenAiCompatibleProvider implements AiProvider {
  name = "openai-compatible";
  available = Boolean(process.env.AI_BASE_URL && process.env.AI_API_KEY);
  async complete(prompt: string, system?: string): Promise<string> {
    const base = (process.env.AI_BASE_URL || "").replace(/\/$/, "");
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.AI_API_KEY}`,
      },
      body: JSON.stringify({
        model: process.env.AI_MODEL || "gpt-4o-mini",
        messages: [
          { role: "system", content: system || "You are a task-management assistant. Reply with JSON only." },
          { role: "user", content: prompt },
        ],
        temperature: 0.2,
      }),
    });
    if (!res.ok) throw new Error(`AI provider returned ${res.status}`);
    const json: any = await res.json();
    return json.choices?.[0]?.message?.content ?? "";
  }
}

class K3SidecarProvider implements AiProvider {
  name = "k3-sidecar";
  available = Boolean(process.env.K3_SIDECAR_URL);
  async complete(prompt: string): Promise<string> {
    const base = (process.env.K3_SIDECAR_URL || "").replace(/\/$/, "");
    const res = await fetch(`${base}/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt, maxTokens: 256 }),
    });
    if (!res.ok) throw new Error(`K3 sidecar returned ${res.status}`);
    const json: any = await res.json();
    return json.text ?? "";
  }
}

export function getAiProvider(): AiProvider {
  const name = (process.env.AI_PROVIDER || "local-rules").toLowerCase();
  if (name === "openai-compatible") return new OpenAiCompatibleProvider();
  if (name === "k3-sidecar") return new K3SidecarProvider();
  return new LocalRulesProvider();
}

export function aiStatus() {
  const provider = getAiProvider();
  return {
    provider: provider.name,
    available: provider.name === "local-rules" ? true : false,
    configured: provider.available,
    verified: provider.name === "local-rules",
    configuredProvider: process.env.AI_PROVIDER || "local-rules",
    note: provider.name === "local-rules"
      ? "Local keyword rules are available; this is not Kimi K3. Suggestions require confirmation."
      : provider.available
        ? `AI provider '${provider.name}' is configured but has not been verified. Requests may send data to the configured endpoint.`
        : `AI provider '${provider.name}' is not configured. Basic task management is unaffected.`,
    k3: {
      note: "Kimi K3 (2.78T params, 1.56 TB checkpoint, 8 GB RAM minimum, ~5–32 s/token) cannot run on a phone. A server integration would require a separately implemented and tested sidecar; none is included here.",
      sidecarConfigured: Boolean(process.env.K3_SIDECAR_URL),
    },
  };
}

/** Parse natural language into a task draft. Never creates anything. */
export async function parseToTask(text: string): Promise<any> {
  const provider = getAiProvider();
  if (!provider.available) {
    // Fall back to local rules so the feature still works offline.
    return JSON.parse(await new LocalRulesProvider().complete(text));
  }
  if (provider.name === "local-rules") {
    return JSON.parse(await provider.complete(text));
  }
  const raw = await provider.complete(
    `Convert this text into a task draft. Reply with JSON only: {"title": string, "description": string, "priority": "low|medium|high|urgent", "dueHint": string|null}. Text: ${text}`
  );
  try {
    return JSON.parse(raw);
  } catch {
    return { title: text.slice(0, 120), description: text, priority: "medium", dueHint: null, raw };
  }
}

export async function summarize(text: string): Promise<string> {
  const provider = getAiProvider();
  if (!provider.available || provider.name === "local-rules") {
    const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
    const first = sentences[0] ?? text.slice(0, 200);
    return `Summary (${sentences.length} sentences): ${first}`;
  }
  return provider.complete(`Summarize the following in 2-3 sentences:\n\n${text}`);
}

export async function suggestPriority(title: string, description: string): Promise<any> {
  const provider = getAiProvider();
  if (!provider.available || provider.name === "local-rules") {
    const parsed = JSON.parse(await new LocalRulesProvider().complete(`${title} ${description}`));
    return { priority: parsed.priority, reason: "Keyword-based heuristic (local-rules provider)." };
  }
  const raw = await provider.complete(
    `Suggest a priority (low|medium|high|urgent) with a one-line reason for this task. Reply JSON only: {"priority": string, "reason": string}. Title: ${title}. Description: ${description}`
  );
  try {
    return JSON.parse(raw);
  } catch {
    return { priority: "medium", reason: raw.slice(0, 200) };
  }
}
