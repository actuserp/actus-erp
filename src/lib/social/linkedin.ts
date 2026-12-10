// LinkedIn publish client: text posts and image posts via the REST API.
//
// Day-one path is a personal profile (author urn:li:person:{memberId}).
// Company pages use urn:li:organization:{orgId}; the code supports them,
// but posting as a company only works once the LinkedIn Community
// Management API review has passed (the user applies Jan 1, 2027).
// Until then LinkedIn returns a permission error, which surfaces as a
// clear Error on the row instead of a silent failure.

const LINKEDIN_VERSION = "202611";

function linkedinErrorMessage(status: number, bodyText: string): string {
  try {
    const body = JSON.parse(bodyText) as { message?: string; serviceErrorCode?: number };
    if (typeof body.message === "string" && body.message.trim()) return body.message.trim();
  } catch {
    // Not JSON: fall through to the raw text.
  }
  const trimmed = bodyText.trim().slice(0, 300);
  return trimmed ? `LinkedIn ${status}: ${trimmed}` : `LinkedIn request failed (${status})`;
}

async function linkedinFetch(
  accessToken: string,
  path: string,
  init: RequestInit,
  parseJson: true
): Promise<unknown>;
async function linkedinFetch(
  accessToken: string,
  path: string,
  init: RequestInit,
  parseJson: false
): Promise<Buffer>;
async function linkedinFetch(
  accessToken: string,
  path: string,
  init: RequestInit,
  parseJson: boolean
): Promise<unknown> {
  const res = await fetch(`https://api.linkedin.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "LinkedIn-Version": LINKEDIN_VERSION,
      "X-Restli-Protocol-Version": "2.0.0",
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    throw new Error(linkedinErrorMessage(res.status, await res.text()));
  }
  if (!parseJson) return Buffer.from(await res.arrayBuffer());
  const text = await res.text();
  return text ? (JSON.parse(text) as unknown) : {};
}

export async function publishToLinkedIn(args: {
  accessToken: string;
  authorUrn: string;
  text: string;
  imageBuffer?: Buffer;
  imageFilename?: string;
}): Promise<{ postUrn: string; postUrl: string }> {
  if (args.text.length > 3000) {
    throw new Error("LinkedIn posts are limited to 3,000 characters");
  }

  let media: { id: string }[] | undefined;
  if (args.imageBuffer) {
    // Step 1: register the upload, which returns an upload URL and the
    // image URN to reference in the post.
    const init = (await linkedinFetch(
      args.accessToken,
      "/rest/images?action=initializeUpload",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initializeUploadRequest: { owner: args.authorUrn } }),
      },
      true
    )) as { value?: { uploadUrl?: string; image?: string } };
    const uploadUrl = init.value?.uploadUrl;
    const imageUrn = init.value?.image;
    if (!uploadUrl || !imageUrn) {
      throw new Error("LinkedIn did not return an image upload URL");
    }
    // Step 2: PUT the raw bytes to the upload URL.
    const putRes = await fetch(uploadUrl, {
      method: "PUT",
      headers: { Authorization: `Bearer ${args.accessToken}` },
      body: args.imageBuffer as unknown as BodyInit,
    });
    if (!putRes.ok) {
      throw new Error(linkedinErrorMessage(putRes.status, await putRes.text()));
    }
    media = [{ id: imageUrn }];
  }

  // Step 3: create the post.
  const created = (await linkedinFetch(
    args.accessToken,
    "/rest/posts",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        author: args.authorUrn,
        commentary: args.text,
        visibility: "PUBLIC",
        distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
        ...(media ? { content: { media } } : {}),
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
      }),
    },
    true
  )) as { id?: string };
  const postUrn = created.id;
  if (!postUrn) throw new Error("LinkedIn did not return a post id");
  return {
    postUrn,
    postUrl: `https://www.linkedin.com/feed/update/${encodeURIComponent(postUrn)}`,
  };
}
