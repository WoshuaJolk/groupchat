// Once a day (see vercel.json), copy npm's download counts to PostHog.
const KEY = "phc_noY5FAuFVvtBwwd6VESJdzN4ThzUpxk7WvtAvp8myGEF";

export async function GET(request) {
  if (!process.env.CRON_SECRET || request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response("no", { status: 401 });
  }
  const npm = await fetch("https://api.npmjs.org/downloads/range/last-week/groupchat.sh");
  if (npm.status === 404) return Response.json({ sent: 0 }); // not published yet
  if (!npm.ok) throw new Error(`npm said ${npm.status}`);
  // npm can be days late and shows 0 until then, so look back a week. The same
  // day always gets the same id, which PostHog counts once.
  const days = (await npm.json()).downloads.filter((d) => d.downloads);
  if (!days.length) return Response.json({ sent: 0 });
  const batch = days.map(({ day, downloads }) => ({
    event: "npm downloads",
    uuid: `00000000-0000-4000-8000-0000${day.replaceAll("-", "")}`,
    timestamp: `${day}T12:00:00Z`,
    properties: { distinct_id: "npm", downloads, $process_person_profile: false },
  }));
  const posthog = await fetch("https://us.i.posthog.com/batch/", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ api_key: KEY, batch }),
  });
  if (!posthog.ok) throw new Error(`PostHog said ${posthog.status}`);
  return Response.json({ sent: batch.length });
}
