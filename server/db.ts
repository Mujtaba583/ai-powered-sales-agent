import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { Pool } from 'pg';

export type UserRole = 'admin' | 'sales' | 'pending';
export type LeadStatus = 'Hot' | 'Warm' | 'New' | 'Closed';

export interface ServerUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  createdAt: string;
}

export interface ServerLead {
  id: string;
  name: string;
  phone: string;
  email: string;
  product: string;
  status: LeadStatus;
  note: string;
  city?: string;
  address?: string;
  monthlyBill?: string;
  source?: string;
  timestamp: string;
  value?: string;
  estimatedKw?: number;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DEFAULT_LEADS: ServerLead[] = [
  {
    id: 'lead-1',
    name: 'Zubair Ahmed',
    phone: '0300-1234567',
    email: 'zubair@gmail.com',
    product: '10kW Hybrid System',
    status: 'Hot',
    note: 'Wants 10kW system for 1-Kanal house in DHA Phase 5. Monthly bill PKR 70,000.',
    city: 'Lahore',
    address: 'DHA Phase 5, Sector C',
    monthlyBill: 'PKR 70,000',
    source: 'Voice Assistant',
    timestamp: 'Today, 10:15 AM',
    value: 'PKR 2.6M',
    estimatedKw: 10,
  },
  {
    id: 'lead-2',
    name: 'Kamran Khan',
    phone: '0321-7654321',
    email: 'kamran@yahoo.com',
    product: '5kW On-Grid System',
    status: 'Warm',
    note: 'Inquired about net metering paperwork and Tier-1 Bifacial panels brand for Gulshan home.',
    city: 'Karachi',
    address: 'Block 13-D, Gulshan-e-Iqbal',
    monthlyBill: 'PKR 35,000',
    source: 'Voice Assistant',
    timestamp: 'Yesterday',
    value: 'PKR 1.35M',
    estimatedKw: 5,
  },
  {
    id: 'lead-3',
    name: 'Ayesha Siddiqua',
    phone: '0333-9876543',
    email: 'ayesha@outlook.com',
    product: '7kW Inverter System',
    status: 'New',
    note: 'Requested free rooftop site assessment and Net Metering for Islamabad residence.',
    city: 'Islamabad',
    address: 'House 42, Street 18, F-10/2',
    monthlyBill: 'PKR 52,000',
    source: 'Voice Assistant',
    timestamp: '2 days ago',
    value: 'PKR 1.85M',
    estimatedKw: 7,
  },
  {
    id: 'lead-4',
    name: 'Dr. Tariq Mahmood',
    phone: '0302-8899112',
    email: 'dr.tariq@hospital.org',
    product: '20kW Commercial System',
    status: 'Hot',
    note: 'Daytime medical clinic load reduction. Needs 3-phase net metering proposal with Huawei inverter.',
    city: 'Faisalabad',
    address: 'Civil Lines, Near DHQ',
    monthlyBill: 'PKR 140,000',
    source: 'Web Consultation',
    timestamp: '3 days ago',
    value: 'PKR 4.9M',
    estimatedKw: 20,
  },
  {
    id: 'lead-5',
    name: 'Hassan Raza',
    phone: '0345-5544332',
    email: 'hassan.r@gmail.com',
    product: '5.12kWh Felicity LiFePO4 Battery',
    status: 'Warm',
    note: 'Suffering from 4-hour evening load shedding, needs 5kWh lithium battery storage for 2 ACs.',
    city: 'Rawalpindi',
    address: 'Bahria Town Phase 4',
    monthlyBill: 'PKR 45,000',
    source: 'Voice Assistant',
    timestamp: '4 days ago',
    value: 'PKR 480k',
    estimatedKw: 3,
  },
];

// Global pool cache for serverless/hot-reload reuse
declare global {
  var _solarPgPool: Pool | undefined;
}

export function isPostgresConfigured(): boolean {
  const url = (process.env.DATABASE_URL || '').trim();
  return Boolean(url && !url.includes('MY_DATABASE_URL'));
}

function getPool(): Pool {
  if (!global._solarPgPool) {
    const connectionString = (process.env.DATABASE_URL || '').trim();
    const isLocal =
      connectionString.includes('localhost') ||
      connectionString.includes('127.0.0.1') ||
      connectionString.includes('sslmode=disable');

    global._solarPgPool = new Pool({
      connectionString,
      max: 5,
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 10000,
      ssl: isLocal ? false : { rejectUnauthorized: false },
    });

    global._solarPgPool.on('error', (err) => {
      console.error('Unexpected PostgreSQL pool error:', err);
    });
  }
  return global._solarPgPool;
}

let schemaInitPromise: Promise<void> | null = null;

async function ensureSchema(): Promise<void> {
  if (!isPostgresConfigured()) return;
  if (!schemaInitPromise) {
    schemaInitPromise = (async () => {
      const pool = getPool();
      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin', 'sales', 'pending')),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      await pool.query(`
        CREATE TABLE IF NOT EXISTS leads (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          phone TEXT NOT NULL,
          email TEXT NOT NULL,
          product TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('Hot', 'Warm', 'New', 'Closed')),
          note TEXT NOT NULL,
          city TEXT DEFAULT 'Pakistan',
          address TEXT DEFAULT '',
          monthly_bill TEXT DEFAULT '',
          source TEXT DEFAULT 'Voice Assistant',
          timestamp_label TEXT NOT NULL,
          value TEXT DEFAULT 'PKR 1.45M',
          estimated_kw INTEGER DEFAULT 5,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      const countRes = await pool.query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM leads');
      if ((countRes.rows[0]?.cnt ?? 0) === 0) {
        for (const lead of DEFAULT_LEADS) {
          await pool.query(
            `INSERT INTO leads (
              id, name, phone, email, product, status, note, city, address,
              monthly_bill, source, timestamp_label, value, estimated_kw
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
            ON CONFLICT (id) DO NOTHING`,
            [
              lead.id,
              lead.name,
              lead.phone,
              lead.email,
              lead.product,
              lead.status,
              lead.note,
              lead.city || 'Pakistan',
              lead.address || '',
              lead.monthlyBill || '',
              lead.source || 'Voice Assistant',
              lead.timestamp,
              lead.value || 'PKR 1.45M',
              lead.estimatedKw ?? 5,
            ]
          );
        }
      }
    })().catch((err) => {
      schemaInitPromise = null;
      throw err;
    });
  }
  await schemaInitPromise;
}

// ============================================================================
// Local Development / Preview Fallback Store (used only when DATABASE_URL unset)
// ============================================================================
const localLeadsFile = process.env.VERCEL
  ? path.join(os.tmpdir(), 'leads_database.json')
  : path.resolve(ROOT_DIR, 'leads_database.json');

let localUsersStore: ServerUser[] = [];
let localLeadsStore: ServerLead[] | null = null;

function getLocalLeads(): ServerLead[] {
  if (localLeadsStore) return localLeadsStore;
  try {
    if (fs.existsSync(localLeadsFile)) {
      const parsed = JSON.parse(fs.readFileSync(localLeadsFile, 'utf-8'));
      if (Array.isArray(parsed) && parsed.length > 0) {
        localLeadsStore = parsed;
        return localLeadsStore;
      }
    }
  } catch (err) {
    console.warn('Could not read local leads store, using initial leads:', err);
  }
  localLeadsStore = [...DEFAULT_LEADS];
  return localLeadsStore;
}

function persistLocalLeads(leads: ServerLead[]): void {
  localLeadsStore = leads;
  try {
    fs.writeFileSync(localLeadsFile, JSON.stringify(leads, null, 2), 'utf-8');
  } catch (err) {
    console.warn('Could not persist local leads store:', err);
  }
}

function mapRowToLead(row: any): ServerLead {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    product: row.product,
    status: row.status,
    note: row.note,
    city: row.city || 'Pakistan',
    address: row.address || '',
    monthlyBill: row.monthly_bill || '',
    source: row.source || 'Voice Assistant',
    timestamp: row.timestamp_label,
    value: row.value || 'PKR 1.45M',
    estimatedKw: typeof row.estimated_kw === 'number' ? row.estimated_kw : 5,
  };
}

function mapRowToUser(row: any): ServerUser {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

// ============================================================================
// User Repository Functions
// ============================================================================
export async function countUsers(): Promise<number> {
  if (!isPostgresConfigured()) {
    return localUsersStore.length;
  }
  try {
    await ensureSchema();
    const res = await getPool().query<{ cnt: number }>('SELECT COUNT(*)::int AS cnt FROM users');
    return res.rows[0]?.cnt ?? 0;
  } catch (err) {
    console.error('Database countUsers error:', err);
    throw new Error('Database operation failed', { cause: err });
  }
}

export async function hasOwnerAccount(): Promise<boolean> {
  if (!isPostgresConfigured()) {
    return localUsersStore.some((u) => u.role === 'admin');
  }
  try {
    await ensureSchema();
    const res = await getPool().query<{ cnt: number }>(
      "SELECT COUNT(*)::int AS cnt FROM users WHERE role = 'admin'"
    );
    return (res.rows[0]?.cnt ?? 0) > 0;
  } catch (err) {
    console.error('Database hasOwnerAccount error:', err);
    throw new Error('Database operation failed', { cause: err });
  }
}

export async function findUserByEmail(email: string): Promise<ServerUser | null> {
  const normalized = email.trim().toLowerCase();
  if (!isPostgresConfigured()) {
    return localUsersStore.find((u) => u.email.toLowerCase() === normalized) || null;
  }
  try {
    await ensureSchema();
    const res = await getPool().query('SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1', [normalized]);
    return res.rows[0] ? mapRowToUser(res.rows[0]) : null;
  } catch (err) {
    console.error('Database findUserByEmail error:', err);
    throw new Error('Database operation failed', { cause: err });
  }
}

export async function findUserById(id: string): Promise<ServerUser | null> {
  if (!isPostgresConfigured()) {
    return localUsersStore.find((u) => u.id === id) || null;
  }
  try {
    await ensureSchema();
    const res = await getPool().query('SELECT * FROM users WHERE id = $1 LIMIT 1', [id]);
    return res.rows[0] ? mapRowToUser(res.rows[0]) : null;
  } catch (err) {
    console.error('Database findUserById error:', err);
    throw new Error('Database operation failed', { cause: err });
  }
}

export async function createUser(input: {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
}): Promise<ServerUser> {
  const normalizedEmail = input.email.trim().toLowerCase();
  if (!isPostgresConfigured()) {
    const created: ServerUser = {
      id: input.id,
      name: input.name.trim(),
      email: normalizedEmail,
      passwordHash: input.passwordHash,
      role: input.role,
      createdAt: new Date().toISOString(),
    };
    localUsersStore.push(created);
    return created;
  }
  try {
    await ensureSchema();
    const res = await getPool().query(
      `INSERT INTO users (id, name, email, password_hash, role)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [input.id, input.name.trim(), normalizedEmail, input.passwordHash, input.role]
    );
    return mapRowToUser(res.rows[0]);
  } catch (err: any) {
    console.error('Database createUser error:', err);
    if (err?.code === '23505') {
      throw new Error('DUPLICATE_EMAIL', { cause: err });
    }
    throw new Error('Database operation failed', { cause: err });
  }
}

export async function listUsers(): Promise<Omit<ServerUser, 'passwordHash'>[]> {
  if (!isPostgresConfigured()) {
    return localUsersStore.map(({ passwordHash: _ph, ...safe }) => safe);
  }
  try {
    await ensureSchema();
    const res = await getPool().query(
      'SELECT id, name, email, role, created_at FROM users ORDER BY created_at ASC'
    );
    return res.rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    }));
  } catch (err) {
    console.error('Database listUsers error:', err);
    throw new Error('Database operation failed', { cause: err });
  }
}

export async function updateUserRole(id: string, role: UserRole): Promise<Omit<ServerUser, 'passwordHash'> | null> {
  if (!isPostgresConfigured()) {
    const idx = localUsersStore.findIndex((u) => u.id === id);
    if (idx === -1) return null;
    localUsersStore[idx] = { ...localUsersStore[idx], role };
    const { passwordHash: _ph, ...safe } = localUsersStore[idx];
    return safe;
  }
  try {
    await ensureSchema();
    const res = await getPool().query(
      'UPDATE users SET role = $1 WHERE id = $2 RETURNING id, name, email, role, created_at',
      [role, id]
    );
    if (!res.rows[0]) return null;
    const row = res.rows[0];
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    };
  } catch (err) {
    console.error('Database updateUserRole error:', err);
    throw new Error('Database operation failed', { cause: err });
  }
}

// ============================================================================
// Lead Repository Functions
// ============================================================================
export async function getAllLeads(): Promise<ServerLead[]> {
  if (!isPostgresConfigured()) {
    return getLocalLeads();
  }
  try {
    await ensureSchema();
    const res = await getPool().query('SELECT * FROM leads ORDER BY created_at DESC');
    return res.rows.map(mapRowToLead);
  } catch (err) {
    console.error('Database getAllLeads error:', err);
    throw new Error('Database operation failed', { cause: err });
  }
}

export async function insertLead(lead: ServerLead): Promise<ServerLead> {
  if (!isPostgresConfigured()) {
    const leads = [lead, ...getLocalLeads()];
    persistLocalLeads(leads);
    return lead;
  }
  try {
    await ensureSchema();
    const res = await getPool().query(
      `INSERT INTO leads (
        id, name, phone, email, product, status, note, city, address,
        monthly_bill, source, timestamp_label, value, estimated_kw
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      RETURNING *`,
      [
        lead.id,
        lead.name,
        lead.phone,
        lead.email,
        lead.product,
        lead.status,
        lead.note,
        lead.city || 'Pakistan',
        lead.address || '',
        lead.monthlyBill || '',
        lead.source || 'Voice Assistant',
        lead.timestamp,
        lead.value || 'PKR 1.45M',
        lead.estimatedKw ?? 5,
      ]
    );
    return mapRowToLead(res.rows[0]);
  } catch (err) {
    console.error('Database insertLead error:', err);
    throw new Error('Database operation failed', { cause: err });
  }
}

export async function updateLeadById(
  id: string,
  updates: Partial<Pick<ServerLead, 'status' | 'note' | 'product' | 'city' | 'address' | 'monthlyBill' | 'value' | 'estimatedKw'>>
): Promise<ServerLead | null> {
  if (!isPostgresConfigured()) {
    const leads = getLocalLeads();
    const idx = leads.findIndex((l) => l.id === id);
    if (idx === -1) return null;
    leads[idx] = { ...leads[idx], ...updates };
    persistLocalLeads(leads);
    return leads[idx];
  }
  try {
    await ensureSchema();
    const fields: string[] = [];
    const values: any[] = [];
    let paramIndex = 1;

    if (updates.status !== undefined) {
      fields.push(`status = $${paramIndex++}`);
      values.push(updates.status);
    }
    if (updates.note !== undefined) {
      fields.push(`note = $${paramIndex++}`);
      values.push(updates.note);
    }
    if (updates.product !== undefined) {
      fields.push(`product = $${paramIndex++}`);
      values.push(updates.product);
    }
    if (updates.city !== undefined) {
      fields.push(`city = $${paramIndex++}`);
      values.push(updates.city);
    }
    if (updates.address !== undefined) {
      fields.push(`address = $${paramIndex++}`);
      values.push(updates.address);
    }
    if (updates.monthlyBill !== undefined) {
      fields.push(`monthly_bill = $${paramIndex++}`);
      values.push(updates.monthlyBill);
    }
    if (updates.value !== undefined) {
      fields.push(`value = $${paramIndex++}`);
      values.push(updates.value);
    }
    if (updates.estimatedKw !== undefined) {
      fields.push(`estimated_kw = $${paramIndex++}`);
      values.push(updates.estimatedKw);
    }

    if (fields.length === 0) {
      const existing = await getPool().query('SELECT * FROM leads WHERE id = $1 LIMIT 1', [id]);
      return existing.rows[0] ? mapRowToLead(existing.rows[0]) : null;
    }

    values.push(id);
    const res = await getPool().query(
      `UPDATE leads SET ${fields.join(', ')} WHERE id = $${paramIndex} RETURNING *`,
      values
    );
    return res.rows[0] ? mapRowToLead(res.rows[0]) : null;
  } catch (err) {
    console.error('Database updateLeadById error:', err);
    throw new Error('Database operation failed', { cause: err });
  }
}

export async function deleteLeadById(id: string): Promise<boolean> {
  if (!isPostgresConfigured()) {
    const leads = getLocalLeads();
    const filtered = leads.filter((l) => l.id !== id);
    if (filtered.length === leads.length) return false;
    persistLocalLeads(filtered);
    return true;
  }
  try {
    await ensureSchema();
    const res = await getPool().query('DELETE FROM leads WHERE id = $1', [id]);
    return (res.rowCount ?? 0) > 0;
  } catch (err) {
    console.error('Database deleteLeadById error:', err);
    throw new Error('Database operation failed', { cause: err });
  }
}
