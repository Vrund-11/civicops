import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const DEMO_PW = __ENV.SEED_DEMO_PASSWORD || 'CivicDev123!';

export const options = {
  vus: Number(__ENV.VUS || 5),
  duration: __ENV.DURATION || '15s',
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500'],
  },
};

export function setup() {
  const res = http.post(
    `${BASE_URL}/api/v1/auth/login`,
    JSON.stringify({
      email: 'officer@metro-city.example',
      password: DEMO_PW,
      organisationSlug: 'metro-city',
    }),
    { headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' } },
  );
  check(res, { 'login ok': (r) => r.status === 200 });
  const jar = http.cookieJar();
  const cookies = jar.cookiesForURL(`${BASE_URL}/api/v1/reports`);
  const accessCookie = cookies.civicops_access ? `civicops_access=${cookies.civicops_access[0]}` : '';
  return { cookieHeader: accessCookie };
}

export default function (data) {
  const headers = { Cookie: data.cookieHeader };

  const h = http.get(`${BASE_URL}/api/v1/health`);
  check(h, { 'health 200': (r) => r.status === 200 });

  const list = http.get(`${BASE_URL}/api/v1/reports?limit=20`, { headers });
  check(list, { 'list 200': (r) => r.status === 200 });

  const dash = http.get(`${BASE_URL}/api/v1/dashboard/summary`, { headers });
  check(dash, { 'dashboard 200': (r) => r.status === 200 });

  sleep(0.2);
}
