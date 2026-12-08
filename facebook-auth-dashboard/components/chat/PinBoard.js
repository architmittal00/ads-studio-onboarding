import Visual from "./Visuals";
import { Safe } from "./ReportView";
import { CloseIcon, PinIcon } from "@/components/icons";
import styles from "@/styles/Chat.module.css";

const when = (iso) => { try { return new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" }); } catch { return ""; } };

/** The pinned board: widgets kept from answers for this ad account (snapshots, as they were when pinned). */
export default function PinBoard({ pins, accountName, loading, onUnpin, onAsk, onClose }) {
  return (
    <div className={styles.modalScrim} onClick={onClose}>
      <div className={`${styles.modalCard} ${styles.boardCard}`} role="dialog" aria-label="Pinned widgets" onClick={(e) => e.stopPropagation()}>
        <div className={styles.modalHead}>
          <div>
            <div className={styles.modalTitle}><PinIcon size={14} /> Pinned{accountName ? ` · ${accountName}` : ""}</div>
            <p className={styles.modalSub}>Widgets you kept from answers, as they were when you pinned them. Pin from any chart with the Pin button.</p>
          </div>
          <button type="button" className={styles.footBtn} aria-label="Close" onClick={onClose}><CloseIcon size={14} /></button>
        </div>
        {loading && <p className={styles.railEmpty}>Loading…</p>}
        {!loading && pins.length === 0 && <p className={styles.railEmpty}>Nothing pinned for this ad account yet.</p>}
        <div className={styles.boardList}>
          {pins.map((p) => (
            <div key={p.id} className={styles.boardItem}>
              <Safe><Visual v={p.visual} onAsk={onAsk} /></Safe>
              <div className={styles.boardFoot}><span>Pinned {when(p.createdAt)}</span><button type="button" className={styles.footBtn} onClick={() => onUnpin(p)}>Unpin</button></div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
