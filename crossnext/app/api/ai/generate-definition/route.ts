import { type NextRequest, NextResponse } from "next/server";
import type { Session } from "next-auth";
import { z } from "zod";
import {
  buildDefinitionSystemPrompt,
  buildUserPrompt,
  isEmptyGeneratedDefinitions,
  normalizeGeneratedDefinitions,
} from "@/lib/ai/prompts";
import { generateWithAnthropic } from "@/lib/ai/providers/anthropic";
import { generateWithGemini } from "@/lib/ai/providers/gemini";
import { generateWithNvidia } from "@/lib/ai/providers/nvidia";
import { generateWithOpenAI } from "@/lib/ai/providers/openai";
import { Permissions } from "@/lib/authz";
import { prisma } from "@/lib/db";
import { filterUniqueDefinitions } from "@/lib/definitionDeduplication";
import { env } from "@/lib/env";
import { apiRoute } from "@/utils/appRoute";

const schema = z.object({
  word: z.string().min(1),
  wordId: z.string().regex(/^\d+$/).optional(),
  count: z.union([z.literal(1), z.literal(3)]).default(1),
  language: z.enum(["ru", "uk", "en"]).default("ru"),
  existing: z.array(z.string()).default([]),
  avoid: z.array(z.string()).default([]),
  // Accept numeric strings too; keep strict bounds
  maxLength: z.coerce.number().int().min(10).max(512).default(255),
});

type Body = z.infer<typeof schema>;

const aiLogEnabled = () => ["1", "true", "yes"].includes(String(process.env.AI_LOG_ERRORS || "").toLowerCase());
const aiLog = (msg: string, meta?: Record<string, unknown>) => {
  if (aiLogEnabled()) console.error("[AI]", msg, meta || {});
};

export const POST = apiRoute<Body>(
  async (_req, body, _params, _user: Session["user"] | null) => {
    // Provider-agnostic config
    const provider = (process.env.AI_PROVIDER || "openai").toLowerCase(); // nvidia|openai|anthropic|gemini
    const commonModel = process.env.AI_MODEL;
    const openAIModel = process.env.OPENAI_MODEL || (provider === "openai" ? commonModel : undefined) || "gpt-4.1-mini";
    const anthropicModel =
      process.env.ANTHROPIC_MODEL ||
      (provider === "anthropic" ? commonModel : undefined) ||
      "claude-3-5-sonnet-20240620";
    const geminiModel =
      process.env.GEMINI_MODEL || (provider === "gemini" ? commonModel : undefined) || "gemini-2.0-flash";
    const nvidiaModel =
      process.env.NVIDIA_MODEL || (provider === "nvidia" ? commonModel : undefined) || "google/gemma-3n-e4b-it";
    const baseUrlOpenAI = (process.env.OPENAI_BASE_URL || process.env.AI_BASE_URL || "https://api.openai.com").replace(
      /\/$/,
      "",
    );
    const baseUrlNvidia = (process.env.NVIDIA_BASE_URL || "https://integrate.api.nvidia.com").replace(/\/$/, "");
    const apiKeyOpenAI = (process.env.OPENAI_API_KEY || process.env.AI_API_KEY)?.trim();
    const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim() || apiKeyOpenAI;
    const geminiKey = process.env.GEMINI_API_KEY?.trim() || process.env.AI_API_KEY?.trim();
    const nvidiaKey = process.env.NVIDIA_API_KEY?.trim() || process.env.AI_API_KEY?.trim();
    const baseUrlGemini = (process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com").replace(
      /\/$/,
      "",
    );
    const extraHeadersRaw = process.env.AI_EXTRA_HEADERS || ""; // JSON object to merge into headers
    let extraHeaders: Record<string, string> = {};
    try {
      if (extraHeadersRaw) extraHeaders = JSON.parse(extraHeadersRaw);
    } catch {
      // ignore malformed
    }

    const requireKey = !["0", "false", "no"].includes(String(process.env.AI_REQUIRE_API_KEY || "1").toLowerCase());
    if (provider === "openai" && requireKey && !apiKeyOpenAI) {
      aiLog("Provider not configured", {
        provider,
        requireKey,
        hasOpenAIKey: Boolean(apiKeyOpenAI),
        baseUrlOpenAI,
      });
      return NextResponse.json(
        {
          success: false,
          message: "AI provider is not configured",
        },
        {
          status: 400,
        },
      );
    }
    if (provider === "anthropic" && requireKey && !anthropicKey) {
      aiLog("Provider not configured", {
        provider,
        requireKey,
        hasAnthropicKey: Boolean(anthropicKey),
      });
      return NextResponse.json(
        {
          success: false,
          message: "AI provider is not configured",
        },
        {
          status: 400,
        },
      );
    }
    if (provider === "gemini" && requireKey && !geminiKey) {
      aiLog("Provider not configured", {
        provider,
        requireKey,
        hasGeminiKey: Boolean(geminiKey),
        baseUrlGemini,
        geminiModel,
      });
      return NextResponse.json(
        {
          success: false,
          message: "AI provider is not configured",
        },
        {
          status: 400,
        },
      );
    }
    if (provider === "nvidia" && requireKey && !nvidiaKey) {
      aiLog("Provider not configured", {
        provider,
        requireKey,
        hasNvidiaKey: Boolean(nvidiaKey),
        baseUrlNvidia,
        nvidiaModel,
      });
      return NextResponse.json(
        {
          success: false,
          message: "AI provider is not configured",
        },
        {
          status: 400,
        },
      );
    }

    const { word, wordId, avoid, language, maxLength, count } = body;
    let existing = body.existing;
    if (wordId) {
      // The list on the client may still be filtered or loading. Read the full active context here.
      const storedWord = await prisma.word_v.findFirst({
        where: { id: BigInt(wordId), is_deleted: false, language: { code: language } },
        select: {
          opred_v: {
            where: {
              is_deleted: false,
              language: { code: language },
              OR: [{ end_date: null }, { end_date: { gte: new Date() } }],
            },
            select: { text_opr: true },
          },
        },
      });
      if (!storedWord) return NextResponse.json({ success: false, message: "Word not found" }, { status: 404 });
      existing = [...new Set([...existing, ...storedWord.opred_v.map((definition) => definition.text_opr)])];
    }
    // Generate a reserve, then apply the display limit after duplicate filtering.
    const candidateCount = count === 3 ? 6 : 1;
    const systemText = buildDefinitionSystemPrompt(candidateCount);
    const timeoutMs = Math.max(1000, Math.min(60000, Number(process.env.AI_TIMEOUT_MS) || 20000));

    try {
      let textOut = "";
      if (provider === "anthropic") {
        const r = await generateWithAnthropic(
          {
            word,
            language,
            existing,
            avoid,
            maxLength,
            count: candidateCount,
          },
          {
            apiKey: anthropicKey,
            model: anthropicModel,
            version: process.env.ANTHROPIC_VERSION || "2023-06-01",
            extraHeaders,
            systemText,
            userText: buildUserPrompt(language, word, existing, maxLength, avoid, candidateCount),
            timeoutMs,
          },
        );
        if (!r.ok) {
          aiLog("Anthropic generation failed", { status: r.status, message: r.message });
          return NextResponse.json(
            {
              success: false,
              message: r.message,
            },
            {
              status: r.status || 502,
            },
          );
        }
        textOut = r.text;
      } else if (provider === "gemini") {
        const r = await generateWithGemini(
          {
            word,
            language,
            existing,
            avoid,
            maxLength,
            count: candidateCount,
          },
          {
            baseUrl: baseUrlGemini,
            apiKey: geminiKey,
            model: geminiModel,
            fallbackModel: process.env.GEMINI_FALLBACK_MODEL || "gemini-2.0-flash",
            pathTemplate: process.env.GEMINI_PATH,
            authHeader: process.env.GEMINI_AUTH_HEADER?.trim(),
            extraHeaders,
            systemText,
            userText: buildUserPrompt(language, word, existing, maxLength, avoid, candidateCount),
            timeoutMs,
          },
        );
        if (!r.ok) {
          aiLog("Gemini generation failed", { status: r.status, message: r.message });
          return NextResponse.json(
            {
              success: false,
              message: r.message,
            },
            {
              status: r.status || 502,
            },
          );
        }
        textOut = r.text;
      } else if (provider === "nvidia") {
        const r = await generateWithNvidia(
          {
            word,
            language,
            existing,
            avoid,
            maxLength,
            count: candidateCount,
          },
          {
            baseUrl: baseUrlNvidia,
            apiKey: nvidiaKey,
            model: nvidiaModel,
            extraHeaders,
            systemText,
            userText: buildUserPrompt(language, word, existing, maxLength, avoid, candidateCount),
            path: process.env.NVIDIA_PATH || "/v1/chat/completions",
            authHeader: process.env.NVIDIA_AUTH_HEADER || "Authorization",
            authScheme: process.env.NVIDIA_AUTH_SCHEME ?? "Bearer",
            temperature: Number(process.env.NVIDIA_TEMPERATURE ?? 0.2),
            topP: Number(process.env.NVIDIA_TOP_P ?? 0.7),
            frequencyPenalty: Number(process.env.NVIDIA_FREQUENCY_PENALTY ?? 0),
            presencePenalty: Number(process.env.NVIDIA_PRESENCE_PENALTY ?? 0),
            timeoutMs,
          },
        );
        if (!r.ok) {
          aiLog("NVIDIA generation failed", { status: r.status, message: r.message });
          return NextResponse.json(
            {
              success: false,
              message: r.message,
            },
            {
              status: r.status || 502,
            },
          );
        }
        textOut = r.text;
      } else {
        const r = await generateWithOpenAI(
          {
            word,
            language,
            existing,
            avoid,
            maxLength,
            count: candidateCount,
          },
          {
            baseUrl: baseUrlOpenAI,
            apiKey: apiKeyOpenAI,
            model: openAIModel,
            extraHeaders,
            systemText,
            userText: buildUserPrompt(language, word, existing, maxLength, avoid, candidateCount),
            path: process.env.AI_PATH || "/v1/chat/completions",
            authHeader: process.env.AI_AUTH_HEADER || "Authorization",
            authScheme: process.env.AI_AUTH_SCHEME ?? "Bearer",
            timeoutMs,
          },
        );
        if (!r.ok) {
          aiLog("OpenAI generation failed", { status: r.status, message: r.message });
          return NextResponse.json(
            {
              success: false,
              message: r.message,
            },
            {
              status: r.status || 502,
            },
          );
        }
        textOut = r.text;
      }
      if (isEmptyGeneratedDefinitions(textOut, candidateCount)) {
        return NextResponse.json(
          { success: false, errorCode: "AI_NO_NEW_DEFINITIONS", message: "No new definitions found" },
          { status: 422 },
        );
      }
      const normalized = normalizeGeneratedDefinitions(
        textOut,
        word,
        [...existing, ...avoid],
        maxLength,
        candidateCount,
      );
      if (!normalized.length) {
        aiLog("AI returned an invalid, duplicate or overlong definition", { provider });
        return NextResponse.json({ success: false, message: "AI returned invalid content" }, { status: 502 });
      }
      const texts = filterUniqueDefinitions(
        normalized,
        [...existing, ...avoid].map((text, id) => ({ id, text, lang: language })),
        language,
      ).slice(0, count);
      if (!texts.length) {
        return NextResponse.json(
          { success: false, errorCode: "AI_NO_UNIQUE_DEFINITIONS", message: "All suggestions are duplicates" },
          { status: 422 },
        );
      }

      return NextResponse.json({
        success: true,
        text: texts[0],
        texts,
      });
    } catch (e: unknown) {
      const msg =
        (
          e as {
            message?: string;
          }
        )?.message || "AI request failed";
      aiLog("AI route exception", { provider, message: msg });
      return NextResponse.json(
        {
          success: false,
          message: msg,
        },
        {
          status: 500,
        },
      );
    }
  },
  {
    schema,
    requireAuth: true,
    permissions: [Permissions.DictionaryWrite],
  },
);

const getHandler = async (
  req: NextRequest,
  _body: unknown,
  _params: Record<string, never>,
  _user: Session["user"] | null,
) => {
  const home = new URL("/", env.NEXTAUTH_URL);
  const ref = req.headers.get("referer");
  if (ref) {
    try {
      const refUrl = new URL(ref);
      if (refUrl.origin === home.origin && refUrl.pathname !== req.nextUrl.pathname) {
        return NextResponse.redirect(refUrl);
      }
    } catch {
      // ignore invalid referrer
    }
  }
  return NextResponse.redirect(home);
};

// Keep GET public so accidental browser navigations never get stuck on JSON 401;
// this route only redirects back (or to "/") and exposes no sensitive data.
export const GET = apiRoute(getHandler);
