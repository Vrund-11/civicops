import http from 'k6/http';
import { check } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const DEMO_PW = __ENV.SEED_DEMO_PASSWORD || 'CivicDev123!';

export const options = {
  vus: 20,
  iterations: 20,
  thresholds: {
    http_req_duration: ['p(95)<500'],
  },
};

export function setup() {
  const loginRes = http.post(
    `${BASE_URL}/api/v1/auth/login`,
    JSON.stringify({ email: 'officer@metro-city.example', password: DEMO_PW, organisationSlug: 'metro-city' }),
    { headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' } },
  );
  check(loginRes, { 'login ok': (r) => r.status === 200 });
  const cookies = http.cookieJar().cookiesForURL(`${BASE_URL}/api/v1/reports`);
  const cookieHeader = cookies.civicops_access ? `civicops_access=${cookies.civicops_access[0]}` : '';
  const workersRes = http.get(`${BASE_URL}/api/v1/workers`, { headers: { Cookie: cookieHeader } });
  const workerId = workersRes.json('data.0.workerId');
  const listRes = http.get(`${BASE_URL}/api/v1/reports?status=triaged&limit=1`, { headers: { Cookie: cookieHeader } });
  const reportId = listRes.json('data.0.id');
  const version = listRes.json('data.0.version') || 1;
  return { cookieHeader, workerId, reportId, version };
}

export default function (data) {
  if (!data.reportId || !data.workerId) return;
  const res = http.post(
    `${BASE_URL}/api/v1/reports/${data.reportId}/assign`,
    JSON.stringify({
      workerId: data.workerId,
      expectedVersion: data.version,
      reason: 'k6 contention test',
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        Origin: 'http://localhost:5173',
        Cookie: data.cookieHeader,
        'Idempotency-Key': `k6-conc-${__VU}-${Date.now()}`,
      },
    },
  );
  check(res, {
    'expected 201 or 409 (zero 5xx)': (r) => r.status === 201 || r.status === 409,
  });
}
