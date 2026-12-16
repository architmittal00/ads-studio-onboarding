import { graphGet } from "../facebookGraph";

export const VALID_ACCOUNT = /^act_\d+$/;
export const VALID_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The ad account's name, read with the person's own token: proves they can use it. -> { name } | { status, error } */
export async function accountFor(session, accountId) {
  if (!VALID_ACCOUNT.test(String(accountId || ""))) return { status: 400, error: "A valid ad account is required" };
  try { const a = await graphGet(`/${accountId}`, session.accessToken, { fields: "name" }); return { name: a.name || accountId }; }
  catch { return { status: 403, error: "You do not have access to that ad account." }; }
}
