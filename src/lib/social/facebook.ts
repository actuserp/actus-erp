// Facebook publish client: posts to a Facebook Page via the Graph API.
//
// Text posts go to /{pageId}/feed; image posts go to /{pageId}/photos as
// multipart/form-data with a caption. Both need a Page access token, which
// the connect flow stores encrypted alongside the connection.

const GRAPH_VERSION = "v21.0";

function facebookErrorMessage(status: number, bodyText: string): string {
  try {
    const body = JSON.parse(bodyText) as { error?: { message?: string } };
    const message = body.error?.message;
    if (typeof message === "string" && message.trim()) return message.trim();
  } catch {
    // Not JSON: fall through to the raw text.
  }
  const trimmed = bodyText.trim().slice(0, 300);
  return trimmed ? `Facebook ${status}: ${trimmed}` : `Facebook request failed (${status})`;
}

async function graphPost(
  pageAccessToken: string,
  path: string,
  body: Record<string, unknown> | FormData
): Promise<{ id: string }> {
  const isForm = body instanceof FormData;
  const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}${path}`, {
    method: "POST",
    headers: isForm
      ? { Authorization: `Bearer ${pageAccessToken}` }
      : { Authorization: `Bearer ${pageAccessToken}`, "Content-Type": "application/json" },
    body: isForm ? body : JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(facebookErrorMessage(res.status, await res.text()));
  }
  const parsed = (await res.json()) as { id?: string };
  if (!parsed.id) throw new Error("Facebook did not return a post id");
  return { id: parsed.id };
}

export async function publishToFacebook(args: {
  pageAccessToken: string;
  pageId: string;
  text: string;
  imageBuffer?: Buffer;
  imageFilename?: string;
}): Promise<{ postId: string; postUrl: string }> {
  if (args.text.length > 63206) {
    throw new Error("Facebook posts are limited to 63,206 characters");
  }

  let postId: string;
  if (args.imageBuffer) {
    const form = new FormData();
    form.append("caption", args.text);
    form.append(
      "source",
      new Blob([args.imageBuffer as unknown as BlobPart], { type: "image/jpeg" }),
      args.imageFilename ?? "image.jpg"
    );
    ({ id: postId } = await graphPost(args.pageAccessToken, `/${args.pageId}/photos`, form));
  } else {
    ({ id: postId } = await graphPost(args.pageAccessToken, `/${args.pageId}/feed`, { message: args.text }));
  }
  return { postId, postUrl: `https://www.facebook.com/${postId}` };
}
