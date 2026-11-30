import { useState } from "react";
import AdsetAdsDrawer from "@/components/AdsetAdsDrawer";

// The number of active ads in an ad set, as a link that opens the list of those ads in a side drawer. Without what the
// list needs (the ad set and the ad account) it is just the number.
export default function AdsInAdsetLink({ flag, accountId, symbol, timeZone, children }) {
  const [open, setOpen] = useState(false);
  const account = accountId || flag.accountId;
  if (!flag.adsetId || !account) return <>{children}</>;
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        title="See the ads in this ad set"
        style={{ background: "none", border: "none", padding: 0, font: "inherit", fontWeight: 700, color: "var(--purple)", textDecoration: "underline", textUnderlineOffset: 2, cursor: "pointer" }}
      >
        {children}
      </button>
      {open && <AdsetAdsDrawer adset={{ id: flag.adsetId, name: flag.adsetName }} accountId={account} symbol={symbol} timeZone={timeZone} highlightAdId={flag.entityId} onClose={() => setOpen(false)} />}
    </>
  );
}
