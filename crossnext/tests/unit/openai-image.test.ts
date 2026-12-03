import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateWordImage } from "@/lib/ai/providers/openaiImage";

const input = { word: "лук", definition: "огородное растение", targetWidth: 5, targetHeight: 4 };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("OpenAI image provider", () => {
  it("requests one image for the selected meaning and center-crops it without padding", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    vi.stubEnv("OPENAI_BASE_URL", "https://api.openai.com");
    vi.stubEnv("OPENAI_IMAGE_MODEL", undefined);
    vi.stubEnv("OPENAI_IMAGE_MAX_EDGE", "512");
    const source = await sharp(
      Buffer.from(`
      <svg xmlns="http://www.w3.org/2000/svg" width="100" height="50">
        <rect width="10" height="50" fill="#ff0000"/>
        <rect x="10" width="25" height="50" fill="#00ff00"/>
        <rect x="35" width="30" height="50" fill="#0000ff"/>
        <rect x="65" width="25" height="50" fill="#ffff00"/>
        <rect x="90" width="10" height="50" fill="#ff00ff"/>
      </svg>
    `),
    )
      .png()
      .toBuffer();
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ data: [{ b64_json: source.toString("base64") }] })));
    const result = await generateWordImage(input);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/images/generations");
    expect(JSON.parse(String(init?.body))).toEqual(
      expect.objectContaining({
        model: "gpt-image-2.6-flare",
        n: 1,
        size: "1024x1024",
        quality: "medium",
        output_format: "png",
      }),
    );
    expect(JSON.parse(String(init?.body)).prompt).toContain('"selectedDefinition":"огородное растение"');
    const metadata = await sharp(result.bytes).metadata();
    expect(metadata.width).toBe(result.width);
    expect(metadata.height).toBe(result.height);
    expect(result.width).toBe(510);
    expect(result.height).toBe(408);
    expect(result.width / result.height).toBe(5 / 4);
    const pixels = await sharp(result.bytes).removeAlpha().raw().toBuffer();
    expect([...pixels.subarray(0, 3)]).toEqual([0, 255, 0]);
    expect([...pixels.subarray(-3)]).toEqual([255, 255, 0]);
  });
  it.each([
    [4, 5, 256, 204, 255],
    [4, 4, 512, 512, 512],
    [6, 4, 256, 255, 170],
  ])("preserves the exact %s:%s ratio with max edge %s", async (targetWidth, targetHeight, maxEdge, width, height) => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    vi.stubEnv("OPENAI_IMAGE_MAX_EDGE", String(maxEdge));
    const source = await sharp({ create: { width: 20, height: 20, channels: 3, background: "white" } })
      .png()
      .toBuffer();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: [{ b64_json: source.toString("base64") }] })),
    );
    const result = await generateWordImage({ ...input, targetWidth, targetHeight });
    expect([result.width, result.height]).toEqual([width, height]);
    expect(result.width / result.height).toBe(targetWidth / targetHeight);
    expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(maxEdge);
  });
  it("requires a key before making a paid request", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("AI_API_KEY", "");
    const fetchMock = vi.spyOn(globalThis, "fetch");
    await expect(generateWordImage(input)).rejects.toMatchObject({ errorCode: "AI_NOT_CONFIGURED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([
    [429, "AI_RATE_LIMITED"],
    [400, "AI_IMAGE_REJECTED"],
    [500, "AI_IMAGE_FAILED"],
  ])("maps upstream %s without exposing its body", async (status, errorCode) => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("private upstream error", { status: Number(status) }));
    await expect(generateWordImage(input)).rejects.toMatchObject({ errorCode, message: errorCode });
  });
  it("rejects an invalid image response", async () => {
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ data: [{ b64_json: "invalid-image" }] })),
    );
    await expect(generateWordImage(input)).rejects.toMatchObject({ errorCode: "AI_IMAGE_FAILED" });
  });
});
