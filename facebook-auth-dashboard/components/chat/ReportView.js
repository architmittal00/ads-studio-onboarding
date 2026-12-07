import { Component, memo } from "react";
import ChatMarkdown from "./ChatMarkdown";
import Visual from "./Visuals";
import styles from "@/styles/Chat.module.css";

const PRIORITY = { high: "Do first", medium: "Next", low: "Later" };

function Actions({ items }) {
  return (
    <div className={styles.actions}>
      {items.map((a, i) => (
        <div key={i} className={`${styles.action} ${styles[`prio_${a.priority}`]}`}>
          <div className={styles.actionHead}>
            <span className={styles.actionNum}>{i + 1}</span>
            <span className={styles.actionTitle}>{a.title}</span>
            <span className={styles.actionPrio}>{PRIORITY[a.priority]}</span>
          </div>
          {a.why && <p><b>Why</b> {a.why}</p>}
          {a.how && <p><b>How</b> {a.how}</p>}
          {a.expected && <p><b>Expect</b> {a.expected}</p>}
          {a.where && <span className={styles.actionWhere}>{a.where}</span>}
        </div>
      ))}
    </div>
  );
}

/** One assistant answer: text, charts and the action plan in the order the agent placed them. */
class Safe extends Component {
  state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  render() { return this.state.bad ? null : this.props.children; }
}

function ReportView({ blocks }) {
  return (
    <div className={styles.report}>
      {blocks.map((b, i) => (b.type === "markdown" ? <ChatMarkdown key={i} text={b.text} /> : b.type === "visual" ? <Safe key={i}><Visual v={b.visual} /></Safe> : b.type === "actions" ? <Actions key={i} items={b.items} /> : null))}
    </div>
  );
}

export default memo(ReportView);
