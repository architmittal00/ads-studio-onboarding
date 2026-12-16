// The one business manager whose ad accounts may get audiences from the Audience Builder. Shared by the server (the real check, in
// createAudience) and the page (to say so up front). NEXT_PUBLIC_AUDIENCE_BM_ID changes it for both.
export const ALLOWED_BM_ID = process.env.NEXT_PUBLIC_AUDIENCE_BM_ID || "700854316695918";
export const BM_BLOCK_MESSAGE = `Audience upload is only available for ad accounts that belong to business ${ALLOWED_BM_ID}. This ad account does not.`;
