export const NEWS_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

export async function uploadNewsImage(file: File, idToken: string): Promise<string> {
  const form = new FormData();
  form.set("image", file);

  const response = await fetch("/api/news/images", {
    method: "POST",
    headers: { Authorization: `Bearer ${idToken}` },
    body: form,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || typeof data?.url !== "string") {
    throw new Error(data?.error || "Image upload failed. Please try again.");
  }
  return data.url;
}
