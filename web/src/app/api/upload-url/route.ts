import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

// Mint a one-time client-upload token. The browser PUTs the ZIP directly to
// Vercel Blob's CDN using this token, bypassing the serverless function body
// limit (4.5 MB on Vercel Hobby). The serverless function only ever sees
// the resulting blob URL.
//
// Requires BLOB_READ_WRITE_TOKEN in the environment (Vercel sets this
// automatically once a Blob store is provisioned for the project).
export async function POST(request: Request): Promise<Response> {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return NextResponse.json(
      {
        error:
          "BLOB_READ_WRITE_TOKEN is not configured on the server. Provision a Vercel Blob store in the dashboard (Storage → Create Database → Blob) or fall back to multipart upload by leaving Vercel Blob unconfigured locally.",
      },
      { status: 503 }
    );
  }

  let body: HandleUploadBody;
  try {
    body = (await request.json()) as HandleUploadBody;
  } catch {
    return NextResponse.json({ error: "invalid JSON" }, { status: 400 });
  }

  try {
    const jsonResponse = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => ({
        allowedContentTypes: [
          "application/zip",
          "application/x-zip-compressed",
          "application/octet-stream",
          "text/plain",
        ],
        // ZIPs of compiled Foundry/Hardhat projects are commonly 25–80 MB.
        // Single-source .sol files are tiny. Cap at 200 MB for safety.
        maximumSizeInBytes: 200 * 1024 * 1024,
        addRandomSuffix: true,
        tokenPayload: JSON.stringify({ pathname }),
      }),
      onUploadCompleted: async () => {
        // No-op — the client sends the resulting URL to /api/jobs which
        // fetches and processes it. We could persist upload metadata here
        // if we wanted to.
      },
    });
    return NextResponse.json(jsonResponse);
  } catch (err) {
    return NextResponse.json(
      { error: (err as Error).message },
      { status: 400 }
    );
  }
}
