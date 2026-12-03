import Head from "next/head";
import { getServerSession } from "next-auth/next";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/router";
import { authOptions } from "./api/auth/[...nextauth]";
import { publicSession } from "@/lib/publicSession";
import { assessmentsOrigin, safeAssessmentsPath } from "@/lib/assessmentsSso";
import Layout from "@/components/Layout";
import { RefreshIcon, ExternalLinkIcon } from "@/components/icons";
import { track } from "@/lib/analytics";
import styles from "@/styles/Home.module.css";

// Fastrr Assessments inside this panel. The frame's address is our own /api/assessments/sso, which signs the person in over
// there and redirects, so there is never a second Google screen. Some browsers (Safari, strict privacy settings) refuse
// the other app's cookie inside a frame; it then tells us with a message and we offer the full-tab version instead.
export default function Assessments({ origin }) {
  const router = useRouter();
  const path = safeAssessmentsPath(typeof router.query.path === "string" ? router.query.path : "/");
  const q = `path=${encodeURIComponent(path)}`;
  const [frameKey, setFrameKey] = useState(0);
  const [needsTab, setNeedsTab] = useState(false);
  const frameRef = useRef(null);

  useEffect(() => {
    function onMessage(e) {
      // Only the Assessments window, from its own address, can say anything here.
      if (e.origin !== origin || e.source !== frameRef.current?.contentWindow) return;
      if (e.data?.type === "assessments:needs-tab") {
        setNeedsTab(true);
        track("assessments_needs_tab");
      } else if (e.data?.type === "assessments:ready") {
        setNeedsTab(false);
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin]);

  return (
    <Layout>
      <Head>
        <title>Assessments</title>
      </Head>
      <div className={styles.assessPage}>
        <div className={styles.assessHead}>
          <h1>Fastrr Assessments</h1>
          <button
            type="button"
            className={`${styles.btnSecondary} ${styles.assessBtn}`}
            onClick={() => {
              setNeedsTab(false);
              setFrameKey((k) => k + 1);
            }}
          >
            <RefreshIcon size={14} />
            Reload
          </button>
          <a
            className={`${styles.btnSecondary} ${styles.assessBtn}`}
            href={`/api/assessments/sso?mode=tab&${q}`}
            target="_blank"
            rel="noopener"
            onClick={() => track("assessments_open_in_tab")}
          >
            <ExternalLinkIcon size={14} />
            Open in new tab
          </a>
        </div>
        {needsTab && (
          <div className={styles.assessNotice} role="note">
            <span>Your browser blocks sign-in inside this page. Open Assessments in its own tab to continue.</span>
            <a className={`${styles.btnPrimary} ${styles.assessBtn}`} href={`/api/assessments/sso?mode=tab&${q}`} target="_blank" rel="noopener">
              <ExternalLinkIcon size={14} />
              Open in new tab
            </a>
          </div>
        )}
        <iframe
          key={frameKey}
          ref={frameRef}
          className={styles.assessFrame}
          title="Fastrr Assessments"
          src={`/api/assessments/sso?mode=embed&${q}`}
          allow="clipboard-write; fullscreen"
        />
      </div>
    </Layout>
  );
}

export async function getServerSideProps(context) {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session) return { redirect: { destination: "/", permanent: false } };
  return { props: { session: publicSession(session), origin: assessmentsOrigin() } };
}
