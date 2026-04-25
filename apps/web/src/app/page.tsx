import { CaseDesk } from "../components/case-desk";
import { getCases } from "../lib/api";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const { cases, offline } = await getCases();
  return <CaseDesk cases={cases} offline={offline} />;
}
