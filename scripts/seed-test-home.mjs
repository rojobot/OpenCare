#!/usr/bin/env node
/**
 * Fills a LOCAL OpenCare with a made-up home, "The Smiths", to try the screens.
 *
 *   SEED_PASSWORD=<at least 10 characters> node scripts/seed-test-home.mjs [http://127.0.0.1:3001]
 *
 * Everything is invented. It refuses any server that is not on this computer,
 * and creates a new account each time rather than touching an existing one.
 */
const base = (process.argv[2] ?? 'http://127.0.0.1:3001').replace(/\/+$/, '');
const password = process.env.SEED_PASSWORD ?? '';

if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname)) {
    console.error('Refused: this script only writes to a server on this computer.');
    process.exit(1);
}
if (password.length < 10) {
    console.error('Set SEED_PASSWORD (at least 10 characters) for the test account.');
    process.exit(1);
}

const headers = { 'Content-Type': 'application/json', 'Accept-Language': 'en' };
async function call(method, path, body) {
    const res = await fetch(`${base}${path}`, { method, headers, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.success === false) throw new Error(`${method} ${path}: ${res.status} ${json.error ?? ''}`);
    return json.data;
}

const pad = (n) => String(n).padStart(2, '0');
const at = (days, time) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${time}:00`;
};

const email = `anna.${Date.now()}@example.com`;
const { token } = await call('POST', '/api/auth/register', { email, password, name: 'Anna Smith' });
headers.Authorization = `Bearer ${token}`;
const circle = await call('POST', '/api/circles', { name: 'The Smiths', recipient_first_name: 'Joan', recipient_last_name: 'Smith' });
headers['X-Circle-Id'] = circle.id ?? circle.circle?.id;

const pills = [
    ['Example tablet A', '10 mg', '08:00', 40],
    ['Example tablet B', '500 mg', '12:00', 9],
    ['Example tablet C', '20 mg', '21:00', 30],
];
for (const [name, dosage, time_of_day, stock] of pills) {
    const made = await call('POST', '/api/medications', { name, dosage, form: 'tablet', with_food: 'with', schedules: [{ time_of_day, quantity: 1 }] });
    await call('PUT', `/api/medications/${made.id ?? made.medication?.id}/stock`, { stock_quantity: stock, stock_alert_threshold: 10 });
}

await call('POST', '/api/events', { title: 'Maria comes to help', category: 'aide', start_time: at(0, '10:00'), end_time: at(0, '11:00') });
await call('POST', '/api/events', { title: 'Dr. Example, yearly check-up', category: 'medical', start_time: at(3, '14:30'), end_time: at(3, '15:00') });
await call('POST', '/api/events', { title: 'Tom for lunch', category: 'visit', start_time: at(1, '12:00'), end_time: at(1, '13:30') });
await call('POST', '/api/tasks', { title: 'Water the plants' });
await call('POST', '/api/tasks', { title: 'Call Sarah' });
for (const name of ['Milk', 'Bread', 'Bananas']) await call('POST', '/api/shopping', { name });
await call('POST', '/api/contacts', { name: 'Tom Smith', type: 'family', phone: '555-0101' });
await call('POST', '/api/contacts', { name: 'Dr. Example', type: 'doctor', phone: '555-0102' });

console.log(`Test home ready at ${base}. Sign in as ${email} with your SEED_PASSWORD.`);
