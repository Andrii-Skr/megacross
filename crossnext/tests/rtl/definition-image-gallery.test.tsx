import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { DefinitionImageGallery } from "@/components/dictionary/DefinitionImageGallery";

vi.mock("next-intl", () => {
  const translate = (key: string) => key;
  return { useTranslations: () => translate };
});

const image = {
  id: "definition:1",
  wordId: "10",
  opredId: "19",
  fileName: "cat.png",
  mimeType: "image/png",
  width: 512,
  height: 512,
  aspectRatio: 1,
  url: "/api/dictionary/def/19/images/1",
};
const url = "/api/dictionary/def/19/images";
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });

afterEach(() => vi.unstubAllGlobals());

it("lists, uploads, generates and deletes images in the dictionary editor gallery", async () => {
  const generated = { ...image, id: "definition:2", fileName: "generated.png", url: `${url}/2` };
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    if (input === url && init?.method === "POST") return json({ images: [image] });
    if (input === `${url}/generate`) return json({ images: [generated] });
    if (input === image.url && init?.method === "DELETE") return json({ success: true });
    if (input === url) return json({ images: [] });
    throw new Error(`Unexpected request: ${input}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  const user = userEvent.setup();
  const { container } = render(<DefinitionImageGallery definitionId="19" />);
  await waitFor(() => expect(screen.getByRole("button", { name: "scanwordsReviewImageUpload" })).toBeEnabled());
  const input = container.querySelector<HTMLInputElement>("input[type=file]");
  if (!input) throw new Error("Missing image upload input");
  await user.upload(input, new File(["png"], "cat.png", { type: "image/png" }));

  const gallery = screen.getByRole("region", { name: "scanwordsReviewImagesOfDefinition" });
  await within(gallery).findByAltText("cat.png");
  const upload = fetchMock.mock.calls.find(([request, init]) => request === url && init?.method === "POST");
  expect((upload?.[1]?.body as FormData).get("targetWidth")).toBeNull();

  await user.click(within(gallery).getByRole("button", { name: "scanwordsReviewImageGenerate" }));
  await within(gallery).findByAltText("generated.png");
  await user.click(within(gallery).getAllByRole("button", { name: "scanwordsReviewImageDeleteNamed" })[1]);
  await waitFor(() => expect(within(gallery).queryByAltText("cat.png")).not.toBeInTheDocument());
  expect(fetchMock).toHaveBeenCalledWith(image.url, expect.objectContaining({ method: "DELETE" }));
  expect(within(gallery).getByAltText("generated.png")).toBeInTheDocument();
});
