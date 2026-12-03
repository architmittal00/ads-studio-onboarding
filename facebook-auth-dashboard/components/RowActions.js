import { readApiResponse } from "@/lib/fetchJson";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "@/styles/Home.module.css";
import { formatMetricValue, LEVEL_OPTIONS } from "@/lib/insightsMetrics";
import { CloseIcon, ChevronIcon, PauseIcon, PlayIcon, CopyIcon, InfoIcon, MoreIcon } from "./icons";
import BottomSheet from "./BottomSheet";
import DuplicateEntityModal from "./DuplicateEntityModal";
import DuplicateCampaignModal from "./DuplicateCampaignModal";
import BulkDuplicateAdsModal from "./BulkDuplicateAdsModal";

// Quick budget bumps — the common "cut it back" / "push it harder" pacing
// moves a performance marketer actually reaches for, rather than typing an
// exact new number every time. The input below is still there for an exact
// value; these just pre-fill it.
const BUDGET_PRESETS = [-50, -20, -10, 10, 20, 50];

// What's actually actionable on this one row, given what Explore already
// knows about it:
//  - Pause/Activate only offered when the current status is cleanly one of
//    those two — a disapproved/pending/archived entity isn't something this
//    simple toggle should pretend to control.
//  - Change Budget only offered when this exact entity (not its parent or
//    children) owns a budget field — pages/api/fb/explore-insights.js only
//    ever sets dailyBudget/lifetimeBudget here when that's true, which is
//    exactly the CBO/ABO-aware check this feature needs (see that file's
//    fetchEntityBudgets comment).
//  - Duplicate (ad/ad set/campaign) opens its own popup (BulkDuplicateAdsModal for an ad — the same one as the bulk Duplicate button — or DuplicateEntityModal for an ad set)
//    right here, same as the budget-change modal below — unlike those two,
//    which are one Graph call each, duplicating is a multi-step creation
//    flow, but it's still fundamentally "confirm something about this row
//    and get right back to the table," not a reason to navigate away to the
//    Launch tab. Needs `row.accountId` (always present — see
//    pages/api/fb/explore-insights.js's row-building code) to know which
//    account to fetch destinations from.
//  - View Details (every level, including Campaign — which otherwise has no
//    actions at all once it's PAUSED with no budget) opens
//    EntityDetailDrawer, read-only, in Explore's own side drawer — never a
//    reason to change anything, so it's offered unconditionally whenever
//    there's a real entity to show, listed first since it's the one every
//    row can always use.
function determineActions(row, level, canInvestigate, canShowHistory, monitor) {
  const actions = [{ key: "details", kind: "details", label: "View Details" }];
  // Campaigns, ad sets and ads, and only where the screen can open it.
  if (canInvestigate && (level === "campaign" || level === "adset" || level === "ad")) actions.push({ key: "investigate", kind: "investigate", label: "Investigate" });
  // Add to / remove from the Monitor watchlist (the screen passes `monitor` = { isMonitored, onToggle }).
  if (monitor && (level === "campaign" || level === "adset" || level === "ad")) actions.push({ key: "monitor", kind: "monitor", label: monitor.isMonitored ? "Remove from monitor" : "Add to monitor" });
  // Last 72 hours of changes to this campaign / ad set / ad and what is below it.
  if (canShowHistory && (level === "campaign" || level === "adset" || level === "ad")) actions.push({ key: "history", kind: "history", label: "Change history" });
  if (row.status === "ACTIVE") {
    actions.push({ key: "pause", kind: "status", label: "Pause", nextStatus: "PAUSED" });
  } else if (row.status === "PAUSED") {
    actions.push({ key: "activate", kind: "status", label: "Activate", nextStatus: "ACTIVE" });
  }
  if (row.dailyBudget != null) {
    actions.push({ key: "budget", kind: "budget", label: "Change Budget", field: "daily_budget", currentValue: row.dailyBudget });
  } else if (row.lifetimeBudget != null) {
    actions.push({ key: "budget", kind: "budget", label: "Change Budget", field: "lifetime_budget", currentValue: row.lifetimeBudget });
  }
  if ((level === "ad" || level === "adset" || level === "campaign") && row.accountId) {
    actions.push({ key: "duplicate", kind: "duplicate", label: "Duplicate" });
  }
  return actions;
}

// Row-level "take an action without leaving this view" control for
// Explore's results table — one action shown directly as a button, several
// shown behind a small "Take Action" menu, nothing shown at all when this
// row has no single entity to act on or nothing about it is actionable.
// Rough height of one menu item (padding + text) and the menu's own border, for deciding which side of the button has room.
const MENU_ITEM_HEIGHT = 38;
const MENU_PADDING = 4;
const MENU_GAP = 4;
const menuStyle = (pos) => ({
  position: "fixed",
  top: pos.top,
  bottom: pos.bottom,
  right: pos.right,
  maxHeight: pos.maxHeight,
  overflowY: "auto",
  zIndex: 900,
});

// `variant="sheet"` (phone cards): a ⋯ button that lists every action in a
// bottom sheet instead of the anchored desktop dropdown — same actions, same
// confirm/duplicate modals underneath.
export default function RowActions({ row, level, currency, onActionApplied, onViewDetails, onInvestigate, onHistory, monitor, variant }) {
  const [menuOpen, setMenuOpen] = useState(false);
  // Viewport-relative {top | bottom, right, maxHeight} for the open menu, computed from the
  // trigger button's own getBoundingClientRect() at open time — see the
  // .rowActionMenu comment in styles/Home.module.css for why this can't just
  // be `position: absolute` anchored to the button. It opens below the button, or above it when
  // there is not room below (a row near the bottom of the screen), and scrolls if neither fits.
  const [menuPos, setMenuPos] = useState(null);
  const [pendingAction, setPendingAction] = useState(null);
  const [duplicating, setDuplicating] = useState(false);
  const triggerRef = useRef(null);

  // A fixed-position menu doesn't move when its *ancestor* scrolls (unlike
  // the old absolutely-positioned one, which rode along with the row) — the
  // table's own internal scroll (`.tableScroll`) wouldn't fire a listener
  // attached to the menu or the window in the bubble phase, since an
  // element's own scroll event doesn't bubble, so this listens during the
  // capture phase instead, which does see it. Closing on any scroll avoids a
  // menu silently drifting away from the button it belongs to.
  useEffect(() => {
    if (!menuOpen || variant === "sheet") return;
    function close() {
      setMenuOpen(false);
    }
    window.addEventListener("scroll", close, true);
    return () => window.removeEventListener("scroll", close, true);
  }, [menuOpen, variant]);

  if (!row.entityId) return null;
  const actions = determineActions(row, level, !!onInvestigate, !!onHistory, monitor);
  if (variant === "icon" && actions.length === 0) return null;

  function openAction(action) {
    setMenuOpen(false);
    if (action.kind === "duplicate") {
      setDuplicating(true);
      return;
    }
    if (action.kind === "details") {
      onViewDetails({ level, id: row.entityId, name: row.entityLabel || row.label });
      return;
    }
    if (action.kind === "monitor") {
      monitor.onToggle();
      return;
    }
    if (action.kind === "history") {
      onHistory({ level, entityId: row.entityId, entityName: row.entityLabel || row.label, accountId: row.accountId, status: row.status });
      return;
    }
    if (action.kind === "investigate") {
      onInvestigate({ level, entityId: row.entityId, entityName: row.entityLabel || row.label, accountId: row.accountId, status: row.status, currency });
      return;
    }
    setPendingAction(action);
  }

  function toggleMenu() {
    if (!menuOpen && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const right = window.innerWidth - rect.right;
      const need = actions.length * MENU_ITEM_HEIGHT + MENU_PADDING;
      const below = window.innerHeight - rect.bottom - MENU_GAP * 2;
      const above = rect.top - MENU_GAP * 2;
      setMenuPos(
        need <= below || below >= above
          ? { top: rect.bottom + MENU_GAP, right, maxHeight: Math.max(below, 120) }
          : { bottom: window.innerHeight - rect.top + MENU_GAP, right, maxHeight: Math.max(above, 120) }
      );
    }
    setMenuOpen((o) => !o);
  }

  const sheetTrigger =
    variant === "sheet" ? (
      <>
        <button type="button" className={styles.cardMoreBtn} onClick={() => setMenuOpen(true)} aria-label="Actions">
          <MoreIcon size={18} />
        </button>
        <BottomSheet open={menuOpen} title={row.entityLabel || row.label || "Actions"} onClose={() => setMenuOpen(false)}>
          <div className={styles.sheetList}>
            {actions.map((action) => (
              <button key={action.key} type="button" className={styles.sheetListItem} onClick={() => openAction(action)}>
                {action.kind === "status" ? (
                  action.nextStatus === "PAUSED" ? (
                    <PauseIcon size={16} />
                  ) : (
                    <PlayIcon size={16} />
                  )
                ) : action.kind === "duplicate" ? (
                  <CopyIcon size={16} />
                ) : action.kind === "details" ? (
                  <InfoIcon size={16} />
                ) : (
                  <span style={{ width: 16 }} />
                )}
                {action.label}
              </button>
            ))}
          </div>
        </BottomSheet>
      </>
    ) : null;

  return (
    <div style={{ position: "relative", display: "inline-block" }}>
      {variant === "sheet" ? (
        sheetTrigger
      ) : variant === "icon" ? (
        // The table's pinned right-hand column: just a ⋯ button, every action (even a single one) in the dropdown.
        <>
          <button
            ref={triggerRef}
            type="button"
            className={styles.rowActionIconBtn}
            aria-label="Actions"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title="Actions"
            onClick={toggleMenu}
            onBlur={() => setTimeout(() => setMenuOpen(false), 150)}
          >
            <MoreIcon size={16} />
          </button>
          {/* In the page body, not the table cell: a pinned column makes its own layer, and the rows below painted over a menu left inside it. */}
          {menuOpen &&
            menuPos &&
            createPortal(
              <div className={styles.rowActionMenu} role="menu" style={menuStyle(menuPos)}>
                {actions.map((action) => (
                  <button key={action.key} type="button" role="menuitem" className={styles.rowActionMenuItem} onMouseDown={() => openAction(action)}>
                    {action.label}
                  </button>
                ))}
              </div>,
              document.body
            )}
        </>
      ) : actions.length === 1 ? (
        <ActionTriggerButton action={actions[0]} onClick={() => openAction(actions[0])} />
      ) : (
        <>
          <button
            ref={triggerRef}
            type="button"
            className={styles.rowActionBtn}
            onClick={toggleMenu}
            onBlur={() => setTimeout(() => setMenuOpen(false), 150)}
          >
            Take Action
            <ChevronIcon direction={menuOpen ? "up" : "down"} size={10} />
          </button>
          {menuOpen &&
            menuPos &&
            createPortal(
              <div className={styles.rowActionMenu} style={menuStyle(menuPos)}>
                {actions.map((action) => (
                  <button key={action.key} type="button" className={styles.rowActionMenuItem} onMouseDown={() => openAction(action)}>
                    {action.label}
                  </button>
                ))}
              </div>,
              document.body
            )}
        </>
      )}
      {/* At the top of the page, not inside the table: a sticky cell is its own stacking context, so a dialog drawn in it
          sat under the table's sticky header and frozen columns and was clipped. */}
      {(pendingAction || duplicating) &&
        createPortal(
          <>
      {pendingAction && (
        <ActionConfirmModal
          row={row}
          level={level}
          action={pendingAction}
          currency={currency}
          onClose={() => setPendingAction(null)}
          onApplied={(patch) => {
            setPendingAction(null);
            onActionApplied(row.entityId, patch);
          }}
        />
      )}
      {duplicating && level === "ad" && (
        <BulkDuplicateAdsModal
          ads={[{ id: row.entityId, name: row.entityLabel || row.label || row.entityId }]}
          accountId={row.accountId}
          currency={currency}
          onClose={() => setDuplicating(false)}
        />
      )}
      {duplicating && level === "adset" && <DuplicateEntityModal row={row} currency={currency} onClose={() => setDuplicating(false)} />}
      {duplicating && level === "campaign" && <DuplicateCampaignModal row={row} onClose={() => setDuplicating(false)} />}
          </>,
          document.body
        )}
    </div>
  );
}

function ActionTriggerButton({ action, onClick }) {
  return (
    <button type="button" className={styles.rowActionBtn} onClick={onClick}>
      {action.kind === "status" ? (
        action.nextStatus === "PAUSED" ? (
          <PauseIcon size={11} />
        ) : (
          <PlayIcon size={11} />
        )
      ) : action.kind === "duplicate" ? (
        <CopyIcon size={11} />
      ) : action.kind === "details" ? (
        <InfoIcon size={11} />
      ) : null}
      {action.label}
    </button>
  );
}

function ActionConfirmModal({ row, level, action, currency, onClose, onApplied }) {
  const [budgetInput, setBudgetInput] = useState(action.kind === "budget" ? String(action.currentValue ?? "") : "");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    function handleKey(e) {
      if (e.key === "Escape" && !loading) onClose();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [loading, onClose]);

  const levelLabel = LEVEL_OPTIONS.find((l) => l.value === level)?.label || "entity";
  const newBudgetValue = action.kind === "budget" ? parseFloat(budgetInput) : null;
  const budgetValid = action.kind !== "budget" || (Number.isFinite(newBudgetValue) && newBudgetValue > 0);

  async function handleConfirm() {
    if (!budgetValid || loading) return;
    setLoading(true);
    setError(null);
    try {
      const body =
        action.kind === "status"
          ? { entityId: row.entityId, action: action.nextStatus === "ACTIVE" ? "activate" : "pause" }
          : {
              entityId: row.entityId,
              action: action.field === "daily_budget" ? "set_daily_budget" : "set_lifetime_budget",
              value: newBudgetValue,
            };
      const res = await fetch("/api/fb/entity-action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      await readApiResponse(res);
      onApplied(
        action.kind === "status"
          ? { status: action.nextStatus }
          : { [action.field === "daily_budget" ? "dailyBudget" : "lifetimeBudget"]: newBudgetValue }
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      onClick={loading ? undefined : onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,.7)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 800,
        padding: 24,
      }}
    >
      <div onClick={(e) => e.stopPropagation()} className={styles.card} style={{ background: "var(--bg)", width: "min(380px, 100%)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 4 }}>
          <div>
            <h2 className={styles.h2} style={{ marginBottom: 2 }}>
              {action.kind === "status" ? action.label : "Change Budget"}
            </h2>
            <p className={styles.sub}>
              {levelLabel}: {row.entityLabel || row.label}
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={loading} aria-label="Close" className={styles.btnSecondary} style={{ padding: 6 }}>
            <CloseIcon size={14} />
          </button>
        </div>

        {action.kind === "status" ? (
          <p className={styles.sub} style={{ marginTop: 16 }}>
            This will {action.nextStatus === "PAUSED" ? "pause" : "activate"} this {levelLabel.toLowerCase()} on Facebook
            immediately.
          </p>
        ) : (
          <div style={{ marginTop: 16 }}>
            <p className={styles.sub}>
              Current {action.field === "daily_budget" ? "daily" : "lifetime"} budget:{" "}
              <strong style={{ color: "var(--t1)" }}>{formatMetricValue(action.currentValue, "currency", currency)}</strong>
            </p>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
              {BUDGET_PRESETS.map((pct) => (
                <button
                  key={pct}
                  type="button"
                  className={styles.btnSecondary}
                  onClick={() => setBudgetInput(String(Math.round(action.currentValue * (1 + pct / 100) * 100) / 100))}
                >
                  {pct > 0 ? `+${pct}%` : `${pct}%`}
                </button>
              ))}
            </div>
            <input
              type="number"
              min="0"
              step="0.01"
              className={styles.select}
              style={{ width: "100%", marginTop: 10 }}
              value={budgetInput}
              onChange={(e) => setBudgetInput(e.target.value)}
            />
            {budgetInput.trim() && !budgetValid && (
              <p className={styles.sub} style={{ color: "var(--red)", marginTop: 6 }}>
                Enter a budget greater than zero.
              </p>
            )}
          </div>
        )}

        {error && (
          <div className={styles.error} style={{ marginTop: 14 }}>
            {error}
          </div>
        )}

        <div style={{ display: "flex", gap: 10, marginTop: 18, justifyContent: "flex-end" }}>
          <button type="button" className={styles.btnSecondary} onClick={onClose} disabled={loading}>
            Cancel
          </button>
          <button type="button" className={styles.btnPrimary} onClick={handleConfirm} disabled={loading || !budgetValid}>
            {loading ? "Applying…" : "Confirm"}
          </button>
        </div>
      </div>
    </div>
  );
}
