import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const DEMO_PW = __ENV.SEED_DEMO_PASSWORD || 'CivicDev123!';

export const options = {
  stages: [
    { duration: '30s', target: 100 },
    { duration: '2m', target: 500 },
    { duration: '2m', target: 500 },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500', 'p(99)<1000'],
  },
};

export function setup() {
  const res = http.post(
    `${BASE_URL}/api/v1/auth/login`,
    JSON.stringify({ email: 'officer@metro-city.example', password: DEMO_PW, organisationSlug: 'metro-city' }),
    { headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:5173' } },
  );
  check(res, { 'login ok': (r) => r.status === 200 });
  const cookies = http.cookieJar().cookiesForURL(`${BASE_URL}/api/v1/reports`);
  const cookieHeader = cookies.civicops_access ? `civicops_access=${cookies.civicops_access[0]}` : '';
  const listRes = http.get(`${BASE_URL}/api/v1/reports?limit=10`, { headers: { Cookie: cookieHeader } });
  const ids = (listRes.json('data') || []).map((r) => r.id);
  return { cookieHeader, ids };
}

export default function (data) {
  const headers = { Cookie: data.cookieHeader };
  const roll = Math.random();
  if (roll < 0.5) {
    const r = http.get(`${BASE_URL}/api/v1/reports?limit=20`, { headers });
    check(r, { 'list 200': (res) => res.status === 200 });
  } else if (roll < 0.8 && data.ids.length > 0) {
    const id = data.ids[Math.floor(Math.random() * data.ids.length)];
    const r = http.get(`${BASE_URL}/api/v1/reports/${id}`, { headers });
    check(r, { 'detail 200': (res) => res.status === 200 });
  } else {
    const r = http.get(`${BASE_URL}/api/v1/dashboard/summary`, { headers });
    check(r, { 'dashboard 200': (res) => res.status === 200 });
  }
  sleep(0.1);
}
