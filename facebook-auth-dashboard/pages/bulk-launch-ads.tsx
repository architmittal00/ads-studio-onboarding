import { getServerSession } from "next-auth/next";
import type { GetServerSidePropsContext } from "next";
import { authOptions } from "./api/auth/[...nextauth]";
import { publicSession } from "@/lib/publicSession";
import BulkLaunchApp from "@/launch-ad/components/BulkLaunchApp";
import PageShell from "@/launch-ad/components/PageShell";

// Many images / videos in, one ad each into existing ad sets — built on the Launch Ad pieces, inside this app's shell.
export default function BulkLaunchAds() {
  return (
    <PageShell title="Bulk Launch Ads">
      <BulkLaunchApp />
    </PageShell>
  );
}

export async function getServerSideProps(context: GetServerSidePropsContext) {
  const session = await getServerSession(context.req, context.res, authOptions);
  if (!session) return { redirect: { destination: "/", permanent: false } };
  return { props: { session: publicSession(session) } };
}
