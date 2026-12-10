import { NextRequest, NextResponse } from 'next/server';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { getSession } from '@/launch-ad/lib/session';

export const dynamic = 'force-dynamic';

// Lets a signed-in person's browser send a video (or an image over the server's 4.5 MB request limit) straight to temporary storage (fast, in parallel pieces) instead of
// through this server. Meta then fetches it from there. Needs BLOB_READ_WRITE_TOKEN; the page falls back to the
// slower route without it.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: { message: 'Not logged in' } }, { status: 401 });
  if (!process.env.BLOB_READ_WRITE_TOKEN) return NextResponse.json({ error: { message: 'Direct upload is not set up' } }, { status: 501 });
  try {
    const body = (await req.json()) as HandleUploadBody;
    const json = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async () => ({
        allowedContentTypes: ['video/mp4', 'video/quicktime', 'image/jpeg', 'image/png'],
        maximumSizeInBytes: 1_000_000_000,
        addRandomSuffix: true,
      }),
    });
    return NextResponse.json(json);
  } catch (e) {
    return NextResponse.json({ error: { message: (e as Error).message } }, { status: 400 });
  }
}
