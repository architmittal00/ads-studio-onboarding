import Head from "next/head";
import { getServerSession } from "next-auth/next";
import { useState } from "react";
import { authOptions } from "./api/auth/[...nextauth]";
import { publicSession } from "@/lib/publicSession";
import { isAdmin } from "@/lib/audience/service";
import Layout from "@/components/Layout";
import Loader from "@/components/Loader";
import { track } from "@/lib/analytics";
import styles from "@/styles/Home.module.css";

// Admin page for the Audience Builder's data. Not in the side menu: admins open /audience-admin directly; everyone else is sent home.

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { error: `Request failed (${res.status})` }; }
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

/** Admin only: uploads the folder built in audience-builder (out/export) so the estimate has data. */
function DataUpload() {
  const [state, setState] = useState({ busy: false, done: 0, total: 0, error: "" });
  async function upload(fileList) {
    const files = [...fileList];
    const byName = (n) => files.find((f) => f.name === n);
    const manifestFile = byName("manifest.json"), cellsFile = byName("cells.json"), cubeFile = byName("cube.json");
    const sketchFiles = files.filter((f) => /^s\d{4}\.json$/.test(f.name));
    if (!manifestFile || !cellsFile || !cubeFile || !sketchFiles.length) return setState({ busy: false, done: 0, total: 0, error: "Pick the audience-builder/out/export folder (it holds manifest.json, cells.json, cube.json and a sketches folder)." });
    try {
      setState({ busy: true, done: 0, total: 0, error: "" });
      const items = [{ key: "manifest", body: await manifestFile.text() }, { key: "cells", body: await cellsFile.text() }];
      const cube = JSON.parse(await cubeFile.text());
      const groups = new Map();
      for (const r of cube) { const k = `${r[0]}/${r[1]}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
      for (const [k, rows] of groups) items.push({ key: `cube/${k}`, body: JSON.stringify(rows) });
      for (const f of sketchFiles) items.push({ key: `sketch/${f.name.replace(/\.json$/, "")}`, body: await f.text() });
      // batches under about 1.5 MB, at most 40 files
      const batches = []; let cur = [], size = 0;
      for (const it of items) { if (cur.length && (size + it.body.length > 1.5e6 || cur.length >= 40)) { batches.push(cur); cur = []; size = 0; } cur.push(it); size += it.body.length; }
      if (cur.length) batches.push(cur);
      setState({ busy: true, done: 0, total: items.length, error: "" });
      let done = 0, next = 0;
      await Promise.all(Array.from({ length: 3 }, async () => {
        while (next < batches.length) { const b = batches[next++]; await api("/api/audience/admin-upload", { method: "POST", body: { items: b } }); done += b.length; setState((s) => ({ ...s, done })); }
      }));
      setState({ busy: false, done: items.length, total: items.length, error: "" });
      track("audience_data_uploaded", { files: items.length });
    } catch (e) { setState((s) => ({ ...s, busy: false, error: e.message })); }
  }
  return (
    <section className={styles.card} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <strong>Audience data (admin)</strong>
      <span className={styles.muted} style={{ fontSize: 13 }}>Upload the folder <code>audience-builder/out/export</code> after each rebuild. It holds hashed counts only, no customer details.</span>
      <input type="file" webkitdirectory="" directory="" multiple disabled={state.busy} onChange={(e) => e.target.files?.length && upload(e.target.files)} />
      {state.busy && <Loader inline label={`Uploading ${state.done} of ${state.total} files…`} />}
      {!state.busy && state.total > 0 && !state.error && <span style={{ fontSize: 13 }}>Uploaded {state.done} files.</span>}
      {state.error && <div className={styles.error}>{state.error}</div>}
    </section>
  );
}


export default function AudienceAdminPage() {
  return (
    <Layout>
      <Head><title>Audience admin · Facebook Auth Dashboard</title></Head>
      <div className={styles.page}>
        <main className={styles.main} style={{ maxWidth: 800, margin: "0 auto" }}>
          <h1 className={styles.h1} style={{ margin: 0 }}>Audience admin</h1>
          <p className={styles.sub} style={{ marginTop: 6 }}>Keeps the data behind the Audience Builder's sizes up to date.</p>
          <DataUpload />
        </main>
      </div>
    </Layout>
  );
}

export async function getServerSideProps(context) {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session) return { redirect: { destination: "/", permanent: false } };
  if (!isAdmin(session)) return { redirect: { destination: "/audience-builder", permanent: false } };
  return { props: { session: publicSession(session) } };
}
