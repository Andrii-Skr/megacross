"use client";

import Image from "next/image";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import type { WordImageOption } from "@/components/scanwords/workspace/model";
import {
  formatWordImageGenerationError,
  formatWordImageUploadError,
  type WordImageUploadErrorPayload,
} from "@/components/scanwords/workspace/wordImageUploadError";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type ImagePayload = WordImageUploadErrorPayload & { images?: WordImageOption[] };

export function DefinitionImageGallery({ definitionId }: { definitionId: string }) {
  const t = useTranslations();
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const [images, setImages] = useState<WordImageOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<"generate" | "upload" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const collectionUrl = `/api/dictionary/def/${encodeURIComponent(definitionId)}/images`;

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch(collectionUrl, { cache: "no-store", signal: controller.signal });
        const payload = (await response.json()) as ImagePayload;
        if (controller.signal.aborted) return;
        if (response.ok && Array.isArray(payload.images)) setImages(payload.images);
        else setError(formatWordImageUploadError(payload, t, "scanwordsReviewImageListError"));
      } catch {
        if (!controller.signal.aborted) setError(t("scanwordsReviewImageListError"));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => {
      controller.abort();
      requestRef.current?.abort();
    };
  }, [collectionUrl, t]);

  async function changeImages(
    action: "generate" | "upload" | "delete",
    url: string,
    init: RequestInit,
    deletedId?: string,
  ) {
    if (loading || requestRef.current) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setBusy(action);
    setError(null);
    const fallbackKey =
      action === "delete"
        ? "scanwordsReviewImageDeleteError"
        : action === "upload"
          ? "scanwordsReviewImageUploadError"
          : "scanwordsReviewImageGenerateError";

    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      const payload = (await response.json().catch(() => ({}))) as ImagePayload;
      if (controller.signal.aborted) return;
      if (!response.ok || (action !== "delete" && !Array.isArray(payload.images))) {
        setError(
          action === "generate"
            ? formatWordImageGenerationError(response.status, payload.errorCode, t)
            : formatWordImageUploadError(payload, t, fallbackKey),
        );
      } else if (deletedId) {
        setImages((previous) => previous.filter((image) => image.id !== deletedId));
      } else if (payload.images) {
        const added = payload.images;
        setImages((previous) => [
          ...added.filter((image) => !previous.some((item) => item.id === image.id)),
          ...previous,
        ]);
      }
    } catch {
      if (!controller.signal.aborted) setError(t(fallbackKey));
    } finally {
      requestRef.current = null;
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  const disabled = loading || busy !== null;

  return (
    <section className="grid gap-3 rounded-md border px-3 py-2" aria-label={t("scanwordsReviewImagesOfDefinition")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{t("scanwordsReviewImagesOfDefinition")}</h3>
        <div className="flex flex-wrap gap-2">
          <Input
            ref={inputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            disabled={disabled}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (!file) return;
              const form = new FormData();
              form.append("file", file, file.name);
              void changeImages("upload", collectionUrl, { method: "POST", body: form });
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            {busy === "upload" ? t("loading") : t("scanwordsReviewImageUpload")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() =>
              void changeImages("generate", `${collectionUrl}/generate`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: "{}",
              })
            }
          >
            {busy === "generate" ? t("scanwordsReviewImageGenerating") : t("scanwordsReviewImageGenerate")}
          </Button>
        </div>
      </div>
      {loading && <output className="text-xs text-muted-foreground">{t("loading")}</output>}
      {images.length > 0 && (
        <ul className="grid max-h-64 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
          {images.map((image) => (
            <li key={image.id} className="min-w-0 rounded-md border p-2">
              <Image
                src={image.url}
                alt={image.fileName}
                width={image.width}
                height={image.height}
                className="h-20 w-full rounded object-contain"
                unoptimized
              />
              <div className="mt-1 flex flex-wrap items-center justify-between gap-x-1">
                <span className="text-xs text-muted-foreground">
                  {t("scanwordsReviewImageMeta", { width: image.width, height: image.height })}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-destructive"
                  aria-label={t("scanwordsReviewImageDeleteNamed", { name: image.fileName })}
                  disabled={disabled}
                  onClick={() => void changeImages("delete", image.url, { method: "DELETE" }, image.id)}
                >
                  {t("delete")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
