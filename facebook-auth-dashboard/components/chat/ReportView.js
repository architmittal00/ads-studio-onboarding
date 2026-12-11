import { Component, memo } from "react";
import ChatMarkdown from "./ChatMarkdown";
import Link from "next/link";
import { useState } from "react";
import Visual, { VerdictCard } from "./Visuals";
import ActionDo from "./ActionDo";
import Choices from "./Choices";
import styles from "@/styles/Chat.module.css";

const WHERE = [[/custom views/i, "/explore", "Custom Views"], [/custom rules/i, "/custom-rules", "Custom Rules"], [/bulk launch/i, "/bulk-launch-ads", "Bulk Launch Ads"], [/launch ad/i, "/launch-ad", "Launch Ad"], [/recommendations/i, "/recommendations", "Recommendations"], [/monitor/i, "/monitor", "Monitor"], [/catalog/i, "/catalog-ads", "Catalog Ads"], [/copy ads/i, "/copy-ads", "Copy Ads"]];

function ActionButtons({ a, accountId }) {
  const [copied, setCopied] = useState(false);
  const target = WHERE.find(([re]) => re.test(a.where || ""));
  const text = `${a.title}\nWhy: ${a.why}\nHow: ${a.how}${a.expected ? `\nExpect: ${a.expected}` : ""}`;
  return (
    <div className={styles.actionBtns}>
      {a.do && <ActionDo d={a.do} accountId={accountId} auto={!!a.ask} />}
      {target && <Link href={target[1]} className={styles.actionBtn}>Open {target[2]}</Link>}
      <button type="button" className={styles.actionBtn} onClick={() => { navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {}); }}>{copied ? "Copied" : "Copy as task"}</button>
    </div>
  );
}

const PRIORITY = { high: "Do first", medium: "Next", low: "Later" };

function Actions({ items, accountId }) {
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
          <ActionButtons a={a} accountId={accountId} />
        </div>
      ))}
    </div>
  );
}

/** One assistant answer: text, charts and the action plan in the order the agent placed them. */
export class Safe extends Component {
  state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  render() { return this.state.bad ? null : this.props.children; }
}

function Gist({ b, ...vp }) {
  return (
    <section className={styles.gist}>
      <div className={styles.gistTag}>At a glance</div>
      <VerdictCard v={b.verdict} />
      {b.items.map((v) => <Safe key={v.id}><Visual v={v} {...vp.of(v)} /></Safe>)}
    </section>
  );
}

function ReportView({ blocks, onAsk, onSend, onPin, pinKeys, msgId, accountId }) {
  const hasGist = blocks[0]?.type === "gist";
  // the props every widget in this answer gets: ask, pin (keyed by message and widget), and the account for period switching
  const of = (v) => ({ onAsk, accountId, onPin: onPin ? (vis) => onPin(vis, `${msgId}:${v.id}`) : undefined, pinned: !!pinKeys?.has(`${msgId}:${v.id}`) });
  return (
    <div className={styles.report}>
      {blocks.map((b, i) => (
        <div key={i} className={styles.blockWrap}>
          {hasGist && i === 1 && <div className={styles.detailTag}>The detail</div>}
          {b.type === "gist" ? <Gist b={b} of={of} /> : b.type === "markdown" ? <ChatMarkdown text={b.text} /> : b.type === "visual" ? <Safe><Visual v={b.visual} {...of(b.visual)} /></Safe> : b.type === "choices" ? <Choices groups={b.groups} onSend={onSend} /> : b.type === "actions" ? <Actions items={b.items} accountId={accountId} /> : null}
        </div>
      ))}
    </div>
  );
}

export default memo(ReportView);
