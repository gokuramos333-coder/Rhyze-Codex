import { runProtectedJob } from '../lib/run-protected-job';

// January 1–31 starts expire January 15–February 14 at midnight Eastern.
// Sweep again for connections in progress at the cutoff.
export default async function checkJanuaryExpirations() {
  const now = Date.now();
  if (
    now < Date.parse('2027-01-15T05:00Z') ||
    now >= Date.parse('2027-02-14T05:35Z')
  )
    return Response.json({ expired: 0 });
  return Response.json(await runProtectedJob('/api/jobs/january-checkouts'));
}

export const config = { schedule: '0,5,15,30 5 * 1,2 *' };
