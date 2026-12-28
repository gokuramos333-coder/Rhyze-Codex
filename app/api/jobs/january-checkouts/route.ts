import { expireJanuaryCheckouts } from '@/lib/payments/january-expiration';

export async function POST(request: Request) {
  if (
    !process.env.JOB_SECRET ||
    request.headers.get('authorization') !== 'Bearer ' + process.env.JOB_SECRET
  )
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  return Response.json({ expired: await expireJanuaryCheckouts() });
}
