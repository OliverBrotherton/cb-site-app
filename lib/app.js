// Every action the app can do, with the PIN / contractor-link checks in one place.
import crypto from 'node:crypto';
import { signSession, readSession, randomToken, safeEqual } from './auth.js';
import { checkQuestions } from './questions.js';
import { runChase } from './chase.js';
import { readTracker, describeChanges, checkValue, fillTracker, TYPE_LABELS, MAX_ROWS } from './tracker.js';
import { emailContractor, emailPmClosedOut, emailScaffolder, emailPmScaffold, emailReady } from './email.js';

const WORKS = ['kitchen', 'bathroom', 'windows', 'roofing', 'external', 'structural'];
const PSTATUS = ['To survey', 'Surveyed', 'In progress', 'Complete'];
const PRIORITY = ['Low', 'Medium', 'High'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHOTO_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const ASB_STATUS = ['Not checked', 'No asbestos found', 'Asbestos present', 'No survey available'];
const ASB_FIELDS = ['asb_status', 'asb_type', 'asb_ref', 'asb_date', 'asb_notes', 'asb_impact', 'asb_docs', 'asb_checked_by', 'asb_checked_at'];
const DELAY_REASONS = ['No access - tenant not in', 'Tenant refused works', 'Tenant illness / vulnerability', 'Asbestos found / awaiting removal', 'Structural issue found', 'Materials not delivered', 'Subcontractor didn\'t attend', 'Weather', 'Waiting for client instruction / variation', 'Utilities (gas, electric, water)', 'Other'];
const DELAY_CAUSES = ['Tenant', 'Client', 'Chas Berger', 'Subcontractor', 'Weather / unforeseen'];
// Site managers can only be copied in on company addresses, so a PIN can't be used to email outsiders
const ccEmail = (env, v) => {
  const e = String(v || '').trim().toLowerCase(); if (!e) return '';
  if (!EMAIL_RE.test(e) || e.length > 200) fail(400, 'Your email doesn\'t look right');
  const domains = String(env.CC_DOMAINS || 'chasberger.co.uk').toLowerCase().split(',').map(d => d.trim()).filter(Boolean);
  if (!domains.some(d => e.endsWith('@' + d))) fail(400, `Use your @${domains[0]} email to be copied in`);
  return e;
};
// New columns are added by the database update; until it's run, save without them rather than fail
async function updateTolerant(store, table, id, patch, optional) {
  try { return await store.update(table, id, patch); }
  catch (e) { if (!/column|schema cache/i.test(e.message || '')) throw e; const r = { ...patch }; optional.forEach(k => delete r[k]); return store.update(table, id, r); }
}
async function insertTolerant(store, table, row, optional) {
  try { return await store.insert(table, [row]); }
  catch (e) { if (!/column|schema cache/i.test(e.message || '')) throw e; const r = { ...row }; optional.forEach(k => delete r[k]); return store.insert(table, [r]); }
}
const SCAFF_CHECKS = ['All work at height finished', 'Roof / elevations signed off', 'Snags at height closed', 'Tenant told', 'Materials and waste cleared'];
const ERECT_CHECKS = ['Tenant told', 'Access and parking agreed', 'Asbestos checked for the scaffold area', 'Area clear (bins, cars, plants)', 'Highway licence in place (if needed)'];
const MAX_ATTEMPTS = 8, ATTEMPT_WINDOW = 15 * 60 * 1000;

export class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const fail = (status, msg) => { throw new HttpError(status, msg); };
const str = (v, max = 2000) => String(v ?? '').trim().slice(0, max);
const strList = (v, max = 50) => (Array.isArray(v) ? v : []).map(x => str(x, 300)).filter(Boolean).slice(0, max);
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o && k in o).map(k => [k, o[k]]));

export function makeApp(store, env) {
  if (!env.ADMIN_PIN || !/^\d{6,}$/.test(env.ADMIN_PIN)) console.warn('ADMIN_PIN must be set to 6+ digits');
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) console.warn('SESSION_SECRET must be set to a long random string');

  // A PIN's fingerprint goes into each session, so changing a PIN locks out every phone that used the old one
  const pinMark = pin => crypto.createHmac('sha256', env.SESSION_SECRET || '').update('pin:' + pin).digest('base64url').slice(0, 16);
  async function validProjects(entries) {
    entries = (entries || []).filter(e => Array.isArray(e) && e.length === 2);
    if (!entries.length) return [];
    const projs = await store.select('projects', { id: entries.map(e => String(e[0])) });
    return projs.filter(p => entries.some(e => e[0] === p.id && safeEqual(e[1], pinMark(p.pin)))).map(p => p.id);
  }

  // ---------- who is asking ----------
  async function context(headers) {
    const ctoken = headers['x-contractor'];
    if (ctoken) {
      const [c] = await store.select('contractors', { token: str(ctoken, 100) });
      if (!c) fail(401, 'This link no longer works. Ask the project manager for a new one.');
      return { role: 'contractor', contractor: c, name: c.name };
    }
    const auth = String(headers.authorization || '').replace(/^Bearer\s+/i, '');
    const s = readSession(auth, env.SESSION_SECRET);
    if (!s) fail(401, 'Enter your PIN again.');
    const name = str(headers['x-name'] && decodeURIComponent(headers['x-name']), 80);
    if (s.r === 'pm') {
      // A PM sees the projects they run, plus any site-team PINs they've also entered
      const [pm] = await store.select('pms', { id: String(s.m) });
      if (!pm || !safeEqual(s.mh || '', pinMark(pm.pin))) fail(401, 'Your PM PIN has changed or been removed. Enter your PIN again.');
      const own = (await store.select('projects', { pm_id: pm.id })).map(p => p.id);
      return { role: 'pm', pm, ownIds: own, projectIds: [...new Set([...own, ...await validProjects(s.p)])], name };
    }
    if (s.r === 'admin') return { role: 'admin', projectIds: null, name };
    if (s.r !== 'staff') fail(401, 'Enter your PIN again.');
    const ids = await validProjects(s.p);
    if (!ids.length) fail(401, 'Your project PIN has changed. Enter the new one.');
    return { role: 'staff', projectIds: ids, name };
  }
  const inScope = (ctx, projectId) => ctx.role === 'admin' || ((ctx.role === 'staff' || ctx.role === 'pm') && projectId && ctx.projectIds.includes(projectId));
  const staffOnly = ctx => { if (!['admin', 'staff', 'pm'].includes(ctx.role)) fail(403, 'Not allowed'); };
  const adminOnly = ctx => { if (ctx.role !== 'admin') fail(403, 'Only the admin PIN can do this'); };
  const managerOnly = ctx => { if (ctx.role !== 'admin' && ctx.role !== 'pm') fail(403, 'Only a project manager PIN can do this'); };
  const ownsProject = (ctx, id) => ctx.role === 'admin' || (ctx.role === 'pm' && ctx.ownIds.includes(id));
  async function pinTaken(pin, self) {
    if (pin === env.ADMIN_PIN) return true;
    if ((await store.select('projects', { pin })).some(p => p.id !== self)) return true;
    return (await store.select('pms', { pin })).some(p => p.id !== self);
  }

  async function propertyFor(ctx, id) {
    const [p] = await store.select('properties', { id: str(id, 60) });
    if (!p || !inScope(ctx, p.project_id)) fail(404, 'That address isn\'t on your projects');
    return p;
  }
  async function snagFor(ctx, id) {
    const [s] = await store.select('snags', { id: str(id, 60) });
    if (!s) fail(404, 'Snag not found');
    if (ctx.role === 'contractor') { if (s.contractor_id !== ctx.contractor.id) fail(404, 'Snag not found'); return s; }
    await propertyFor(ctx, s.property_id); return s;
  }
  // Scaffold call-offs need the latest database update; until it's run, the rest of the app keeps working
  const scaffoldsWhere = async where => { try { return await store.select('scaffolds', where); } catch (e) { console.error('scaffolds table missing? run supabase/schema.sql', e.message); return []; } };
  const delaysWhere = async where => { try { return await store.select('delays', where); } catch (e) { console.error('delays table missing? run supabase/schema.sql', e.message); return []; } };
  // Survey questions live in the settings table: 'questions' is the company set (admin),
  // 'questions:<projectId>' a project's own set (its PM). None saved means the built-in set.
  const qKey = pid => pid ? 'questions:' + pid : 'questions';
  const prevKey = pid => pid ? 'questions_prev:' + pid : 'questions_prev';
  async function setting(key) { try { const [row] = await store.select('settings', { key }); return row || null; } catch (e) { return null; } }
  async function putSetting(key, row) { const old = await setting(key); if (old) await store.update('settings', old.id, row); else await store.insert('settings', [{ key, ...row }]); }
  async function dropSetting(key) { const old = await setting(key); if (old) await store.remove('settings', old.id); }
  async function questionScope(ctx, project_id) {
    if (!project_id) { adminOnly(ctx); return null; }
    const pid = str(project_id, 60);
    // PMs on projects they run; site managers on the project their PIN is for. Never another project.
    if (!(ownsProject(ctx, pid) || (ctx.role === 'staff' && inScope(ctx, pid)))) fail(403, 'You can only change the questions on your own projects');
    return pid;
  }
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const newId = v => (UUID_RE.test(String(v || '')) ? String(v).toLowerCase() : undefined);
  async function already(table, id) { if (!id) return null; const [r] = await store.select(table, { id }); return r || null; }
  // A project's works tracker set-up (columns, lists, statuses), or null
  const trackerKey = pid => 'tracker:' + pid;
  async function trackerFor(pid) { if (!pid) return null; const row = await setting(trackerKey(pid)); return row ? row.value : null; }
  async function scaffoldFor(ctx, id) {
    const [sc] = await store.select('scaffolds', { id: str(id, 60) });
    if (!sc) fail(404, 'Not found');
    if (ctx.role === 'contractor') { if (sc.contractor_id !== ctx.contractor.id) fail(404, 'Not found'); return sc; }
    await propertyFor(ctx, sc.property_id); return sc;
  }
  async function scaffoldContext(sc) {
    const [property] = await store.select('properties', { id: sc.property_id });
    const [project] = property && property.project_id ? await store.select('projects', { id: property.project_id }) : [];
    const [contractor] = await store.select('contractors', { id: sc.contractor_id });
    return { property, project, contractor };
  }
  async function sendScaffold(sc, kind) {
    const { property, project, contractor } = await scaffoldContext(sc);
    if (!contractor) return store.update('scaffolds', sc.id, { email_status: 'failed', email_error: 'The scaffolder has been removed from the project' });
    try {
      await emailScaffolder(env, store, { scaffold: sc, property, project, contractor, kind });
      return store.update('scaffolds', sc.id, { email_status: 'sent', emailed_at: Date.now(), emailed_to: contractor.email, email_error: '' });
    } catch (e) {
      console.error('scaffold email failed', e.message);
      return store.update('scaffolds', sc.id, { email_status: 'failed', email_error: emailReady(env) ? String(e.message || 'The email server refused it').slice(0, 200) : 'Email isn\'t set up yet' });
    }
  }
  async function snagContext(s) {
    const [property] = await store.select('properties', { id: s.property_id });
    const [project] = property && property.project_id ? await store.select('projects', { id: property.project_id }) : [];
    const [contractor] = s.contractor_id ? await store.select('contractors', { id: s.contractor_id }) : [];
    return { property, project, contractor };
  }
  async function sendSnag(s, kind) {
    const { property, project, contractor } = await snagContext(s);
    if (!contractor) return s;
    try {
      await emailContractor(env, store, { snag: s, property, project, contractor, kind });
      return store.update('snags', s.id, { email_status: 'sent', emailed_at: Date.now(), emailed_to: contractor.email, email_error: '' });
    } catch (e) {
      console.error('email failed', e.message);
      return store.update('snags', s.id, { email_status: 'failed', email_error: emailReady(env) ? String(e.message || 'The email server refused it').slice(0, 200) : 'Email isn\'t set up yet' });
    }
  }

  const actions = {
    // ---------- unlock ----------
    async login({ pin, current }, _ctx, ip) {
      pin = str(pin, 20);
      if (await store.countSince('login_attempts', { ip }, 'at', Date.now() - ATTEMPT_WINDOW) >= MAX_ATTEMPTS) fail(429, 'Too many wrong PINs. Wait 15 minutes and try again.');
      const prev = readSession(current, env.SESSION_SECRET);
      const keep = prev && Array.isArray(prev.p) ? prev.p.filter(e => Array.isArray(e)) : [];
      if (env.ADMIN_PIN && safeEqual(pin, env.ADMIN_PIN)) return { token: signSession({ r: 'admin' }, env.SESSION_SECRET), role: 'admin' };
      const [pm] = /^\d{6}$/.test(pin) ? await store.select('pms', { pin }) : [];
      if (pm) {
        if (prev && prev.r === 'admin') return { token: current, role: 'admin' };
        return { token: signSession({ r: 'pm', m: pm.id, mh: pinMark(pm.pin), p: keep }, env.SESSION_SECRET), role: 'pm', project: pm.name };
      }
      const [project] = /^\d{6}$/.test(pin) ? await store.select('projects', { pin }) : [];
      if (!project) { await store.insert('login_attempts', [{ ip, at: Date.now() }]); fail(401, 'That PIN isn\'t right. Check it with your project manager.'); }
      if (prev && prev.r === 'admin') return { token: current, role: 'admin', project: project.name };
      const entries = [...keep.filter(e => e[0] !== project.id), [project.id, pinMark(project.pin)]].slice(-30);
      if (prev && prev.r === 'pm') return { token: signSession({ r: 'pm', m: prev.m, mh: prev.mh, p: entries }, env.SESSION_SECRET), role: 'pm', project: project.name };
      return { token: signSession({ r: 'staff', p: entries }, env.SESSION_SECRET), role: 'staff', project: project.name };
    },

    // ---------- everything this person can see ----------
    async data(_, ctx) {
      if (ctx.role === 'contractor') {
        const c = ctx.contractor;
        const snags = await store.select('snags', { contractor_id: c.id });
        const scaffolds = await scaffoldsWhere({ contractor_id: c.id });
        const pids = [...new Set([...snags, ...scaffolds].map(s => s.property_id))];
        const props = pids.length ? await store.select('properties', { id: pids }) : [];
        const [project] = await store.select('projects', { id: c.project_id });
        return { role: 'contractor', me: { name: c.name, id: c.id }, projects: project ? [{ id: project.id, name: project.name }] : [], contractors: [{ id: c.id, name: c.name, project_id: c.project_id }],
          properties: props.map(p => pick(p, ['id', 'address', 'postcode', 'notes', 'project_id', ...ASB_FIELDS])), surveys: [],
          snags: snags.map(s => ({ ...s, email_error: '' })), scaffolds: scaffolds.map(s => ({ ...s, email_error: '' })), emailReady: false };
      }
      const where = ctx.role === 'admin' ? {} : { id: ctx.projectIds };
      const projects = await store.select('projects', where);
      const pids = projects.map(p => p.id);
      const contractors = ctx.role === 'admin' ? await store.select('contractors') : await store.select('contractors', { project_id: pids });
      const properties = ctx.role === 'admin' ? await store.select('properties') : await store.select('properties', { project_id: pids });
      const propIds = properties.map(p => p.id);
      const surveys = ctx.role === 'admin' ? await store.select('surveys') : await store.select('surveys', { property_id: propIds });
      const snags = ctx.role === 'admin' ? await store.select('snags') : await store.select('snags', { property_id: propIds });
      const scaffolds = await scaffoldsWhere(ctx.role === 'admin' ? {} : { property_id: propIds });
      const delays = await delaysWhere(ctx.role === 'admin' ? {} : { property_id: propIds });
      const manages = id => ownsProject(ctx, id);
      return {
        role: ctx.role,
        me: ctx.role === 'pm' ? { name: ctx.pm.name, email: ctx.pm.email } : null,
        pms: ctx.role === 'admin' ? await store.select('pms') : [],
        projects: projects.map(p => manages(p.id) ? { ...p, manages: true } : pick(p, ['id', 'name', 'pm_email', 'created_at'])),
        contractors: contractors.map(c => pick(c, ['id', 'project_id', 'name', 'email', 'trade', 'token'])),
        properties, surveys, snags, scaffolds, delays, emailReady: emailReady(env),
        trackers: await (async () => {
          let rows = []; try { rows = await store.select('settings', { key: pids.map(trackerKey) }); } catch (e) { return {}; }
          return Object.fromEntries(rows.map(r => [r.key.slice(8), { config: r.value.config, folder: r.value.folder || '', updated_at: r.updated_at, updated_by: r.updated_by }]));
        })(),
        questions: await (async () => {
          const keys = ['questions', ...pids.flatMap(id => [qKey(id), prevKey(id)]), 'questions_prev'];
          let rows = []; try { rows = await store.select('settings', { key: keys }); } catch (e) { return null; }
          const get = k => rows.find(r => r.key === k);
          const pack = (k, pk) => { const r = get(k); return r ? { value: r.value, updated_at: r.updated_at, updated_by: r.updated_by, canUndo: !!get(pk) } : (get(pk) ? { value: null, canUndo: true } : null); };
          return { company: pack('questions', 'questions_prev'), projects: Object.fromEntries(pids.map(id => [id, pack(qKey(id), prevKey(id))]).filter(([, v]) => v)) };
        })(),
      };
    },

    // ---------- photos ----------
    async uploadPhoto({ data, type }, ctx) {
      const ext = PHOTO_TYPES[type]; if (!ext) fail(400, 'Photos must be JPG, PNG or WebP');
      const buf = Buffer.from(String(data || ''), 'base64');
      if (!buf.length) fail(400, 'That file is empty');
      if (type === 'application/pdf' ? buf.length > 3 * 1024 * 1024 : buf.length > 6 * 1024 * 1024) fail(400, type === 'application/pdf' ? 'That PDF is over 3 MB. Take photos of the key pages instead.' : 'That photo is too big');
      if (type === 'application/pdf' && buf.subarray(0, 5).toString() !== '%PDF-') fail(400, 'That file isn\'t a PDF');
      const d = new Date(); const path = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}/${crypto.randomUUID()}.${ext}`;
      await store.putPhoto(path, buf, type);
      return { path };
    },

    // ---------- project managers (admin) ----------
    async savePm({ id, name, email, pin }, ctx) {
      adminOnly(ctx);
      name = str(name, 120); email = str(email, 200); pin = str(pin, 6);
      if (!name) fail(400, 'Put their name in');
      if (email && !EMAIL_RE.test(email)) fail(400, 'Their email doesn\'t look right');
      if (!/^\d{6}$/.test(pin)) fail(400, 'The PIN must be 6 numbers');
      if (await pinTaken(pin, id)) fail(400, 'That PIN is already in use. Tap New PIN.');
      if (id) { const u = await store.update('pms', str(id, 60), { name, email, pin }); if (!u) fail(404, 'Not found'); return { id: u.id }; }
      const [pm] = await store.insert('pms', [{ name, email, pin }]); return { id: pm.id };
    },
    async deletePm({ id }, ctx) { adminOnly(ctx); await store.remove('pms', str(id, 60)); return {}; },

    // ---------- projects (admin and PMs) ----------
    async saveProject({ id, name, pm_email, pin, contractors, pm_id }, ctx) {
      managerOnly(ctx);
      if (id && !ownsProject(ctx, id)) fail(403, 'You can only change projects you run');
      name = str(name, 120); pm_email = str(pm_email, 200); pin = str(pin, 6);
      if (!name) fail(400, 'Give the project a name');
      if (pm_email && !EMAIL_RE.test(pm_email)) fail(400, 'The PM email doesn\'t look right');
      if (!/^\d{6}$/.test(pin)) fail(400, 'The PIN must be 6 numbers');
      if (await pinTaken(pin, id)) fail(400, 'That PIN is already in use. Tap New PIN.');
      let owner = ctx.role === 'pm' ? ctx.pm.id : (pm_id ? str(pm_id, 60) : null);
      if (ctx.role === 'admin' && owner && !(await store.select('pms', { id: owner })).length) fail(400, 'That project manager no longer exists');
      const cs = (Array.isArray(contractors) ? contractors : []).slice(0, 50).map(c => ({ id: c.id ? str(c.id, 60) : null, name: str(c.name, 120), email: str(c.email, 200), trade: str(c.trade, 60) })).filter(c => c.name || c.email);
      const bad = cs.find(c => !c.name || !EMAIL_RE.test(c.email)); if (bad) fail(400, bad.name ? `Check the email for ${bad.name}` : 'Every contractor needs a name');
      let project;
      if (id) { [project] = await store.select('projects', { id: str(id, 60) }); if (!project) fail(404, 'Project not found'); project = await store.update('projects', project.id, { name, pm_email, pin, ...(ctx.role === 'admin' ? { pm_id: owner } : {}) }); }
      else [project] = await store.insert('projects', [{ name, pm_email, pin, pm_id: owner }]);
      const existing = await store.select('contractors', { project_id: project.id });
      for (const old of existing) if (!cs.some(c => c.id === old.id)) await store.remove('contractors', old.id);
      for (const c of cs) {
        const old = existing.find(x => x.id === c.id);
        if (old) await store.update('contractors', old.id, { name: c.name, email: c.email, trade: c.trade });
        else await store.insert('contractors', [{ project_id: project.id, name: c.name, email: c.email, trade: c.trade, token: randomToken() }]);
      }
      return { id: project.id };
    },
    async deleteProject({ id }, ctx) { managerOnly(ctx); id = str(id, 60); if (!ownsProject(ctx, id)) fail(403, 'You can only delete projects you run'); await store.remove('projects', id); return {}; },
    async newContractorLink({ id }, ctx) {
      managerOnly(ctx); const [c] = await store.select('contractors', { id: str(id, 60) });
      if (!c || !ownsProject(ctx, c.project_id)) fail(404, 'Contractor not found');
      await store.update('contractors', c.id, { token: randomToken() }); return {};
    },

    // ---------- addresses ----------
    async addProperties({ project_id, rows, works }, ctx) {
      staffOnly(ctx);
      project_id = project_id ? str(project_id, 60) : null;
      if (project_id ? !inScope(ctx, project_id) : ctx.role !== 'admin') fail(403, 'Pick one of your projects');
      const defWorks = strList(works).filter(w => WORKS.includes(w));
      const startStatus = (await trackerFor(project_id)) ? '' : 'To survey';
      const key = (a, p) => (a + '|' + p).toLowerCase().replace(/[^a-z0-9|]/g, '');
      const have = new Set((await store.select('properties', project_id ? { project_id } : {})).map(p => key(p.address, p.postcode)));
      const out = [];
      for (const r of (Array.isArray(rows) ? rows : []).slice(0, 5000)) {
        const address = str(r.address, 300); if (!address) continue;
        const postcode = str(r.postcode, 10).toUpperCase(); const k = key(address, postcode);
        if (have.has(k)) continue; have.add(k);
        const w = strList(r.works).filter(x => WORKS.includes(x));
        out.push({ project_id, address, postcode, ref: str(r.ref, 60), works: w.length ? w : defWorks, notes: str(r.notes, 2000), status: startStatus });
      }
      await store.insert('properties', out);
      return { added: out.length };
    },
    async updateProperty({ id, patch }, ctx) {
      staffOnly(ctx); const p = await propertyFor(ctx, id); const up = {};
      if (patch.address !== undefined) up.address = str(patch.address, 300) || p.address;
      if (patch.postcode !== undefined) up.postcode = str(patch.postcode, 10).toUpperCase();
      if (patch.ref !== undefined) up.ref = str(patch.ref, 60);
      if (patch.notes !== undefined) up.notes = str(patch.notes, 2000);
      if (patch.works !== undefined) up.works = strList(patch.works).filter(w => WORKS.includes(w));
      if (patch.status !== undefined) {
        const tr = await trackerFor(p.project_id);
        const ok = tr ? patch.status === '' || tr.config.statuses.some(x => x.name === patch.status) : PSTATUS.includes(patch.status);
        if (!ok) fail(400, 'Unknown status'); up.status = patch.status;
      }
      if (patch.project_id !== undefined) { const np = patch.project_id ? str(patch.project_id, 60) : null; if (np ? !inScope(ctx, np) : ctx.role !== 'admin') fail(403, 'Pick one of your projects'); up.project_id = np; }
      return { property: await store.update('properties', p.id, up) };
    },
    async moveProperties({ ids, project_id }, ctx) {
      staffOnly(ctx); const np = project_id ? str(project_id, 60) : null;
      if (np ? !inScope(ctx, np) : ctx.role !== 'admin') fail(403, 'Pick one of your projects');
      let n = 0; for (const id of strList(ids, 2000)) { const p = await propertyFor(ctx, id); await store.update('properties', p.id, { project_id: np }); n++; }
      return { moved: n };
    },
    // Bulk delete: project managers and admin only, and only on projects they run
    async deleteProperties({ ids }, ctx) {
      managerOnly(ctx);
      const list = strList(ids, 5000);
      const props = list.length ? await store.select('properties', { id: list }) : [];
      const bad = props.find(p => p.project_id ? !ownsProject(ctx, p.project_id) : ctx.role !== 'admin');
      if (bad || props.length !== list.length) fail(403, 'You can only delete addresses on projects you run');
      for (const p of props) await store.remove('properties', p.id);
      return { deleted: props.length };
    },
    async deleteProperty({ id }, ctx) { staffOnly(ctx); const p = await propertyFor(ctx, id); await store.remove('properties', p.id); return {}; },

    // ---------- surveys ----------
    async saveSurvey({ id, property_id, type, answers, photos, submit, create_id }, ctx) {
      staffOnly(ctx);
      const p = await propertyFor(ctx, property_id);
      if (!WORKS.includes(type)) fail(400, 'Unknown survey type');
      const clean = {}; for (const [k, v] of Object.entries(answers || {}).slice(0, 300)) clean[str(k, 40)] = Array.isArray(v) ? strList(v) : str(v, 4000);
      const ph = {}; for (const [k, v] of Object.entries(photos || {}).slice(0, 40)) ph[str(k, 20)] = strList(v, 30);
      const now = Date.now();
      let sv;
      if (id) {
        const [old] = await store.select('surveys', { id: str(id, 60) }); if (!old || old.property_id !== p.id) fail(404, 'Survey not found');
        const status = submit || old.status === 'submitted' ? 'submitted' : 'draft';
        sv = await store.update('surveys', old.id, { answers: clean, photos: ph, status, updated_at: now, submitted_at: old.submitted_at || (submit ? now : null) });
      } else {
        const cid = newId(create_id); const was = await already('surveys', cid);
        if (was) { if (was.property_id !== p.id) fail(400, 'That survey belongs to another address'); return { survey: was }; }
        [sv] = await store.insert('surveys', [{ ...(cid ? { id: cid } : {}), property_id: p.id, type, answers: clean, photos: ph, status: submit ? 'submitted' : 'draft', by_name: ctx.name, updated_at: now, submitted_at: submit ? now : null }]);
      }
      if (sv.status === 'submitted' && p.status === 'To survey' && !(await trackerFor(p.project_id))) await store.update('properties', p.id, { status: 'Surveyed' });
      return { survey: sv };
    },

    // ---------- snags ----------
    async createSnag(b, ctx) {
      staffOnly(ctx);
      const p = await propertyFor(ctx, b.property_id);
      const cid = newId(b.create_id); const was = await already('snags', cid);
      if (was) { if (was.property_id !== p.id) fail(400, 'That snag belongs to another address'); return { snag: was }; }
      const title = str(b.title, 200); if (!title) fail(400, 'Say what\'s wrong in a few words');
      let contractor_id = null;
      if (b.contractor_id) {
        const [c] = await store.select('contractors', { id: str(b.contractor_id, 60) });
        if (!c || c.project_id !== p.project_id) fail(400, 'That contractor isn\'t on this project');
        contractor_id = c.id;
      }
      const due = /^\d{4}-\d{2}-\d{2}$/.test(b.due || '') ? b.due : '';
      const raised_by_email = ccEmail(env, b.ccEmail);
      let [s] = await insertTolerant(store, 'snags', { ...(cid ? { id: cid } : {}),
        property_id: p.id, contractor_id, title, location: str(b.location, 100), trade: str(b.trade, 60),
        priority: PRIORITY.includes(b.priority) ? b.priority : 'Medium', due, notes: str(b.notes, 4000),
        photos: strList(b.photos, 20), raised_by: ctx.name, raised_at: Date.now(),
        email_status: contractor_id ? (b.sendEmail ? 'pending' : 'none') : 'none', raised_by_email,
      }, ['raised_by_email']);
      if (contractor_id && b.sendEmail) s = await sendSnag(s, 'new');
      return { snag: s };
    },
    async snagAction({ id, op, photos, note, reason }, ctx) {
      staffOnly(ctx); const s = await snagFor(ctx, id); const now = Date.now();
      if (op === 'fixed') return { snag: await store.update('snags', s.id, { status: 'fixed', fixed_at: now, fixed_by: ctx.name, fix_photos: [...s.fix_photos, ...strList(photos, 20)], fix_note: str(note, 2000) || s.fix_note, reopen_reason: '' }) };
      if (op === 'close') return { snag: await store.update('snags', s.id, { status: 'closed', closed_at: now, closed_by: ctx.name }) };
      if (op === 'reopen') {
        let u = await updateTolerant(store, 'snags', s.id, { status: 'open', closed_at: null, closed_by: '', reopen_reason: str(reason, 1000), last_chased: '', chase_count: 0, email_status: s.contractor_id ? 'pending' : 'none' }, ['last_chased', 'chase_count']);
        if (s.contractor_id) u = await sendSnag(u, 'reopen');
        return { snag: u };
      }
      fail(400, 'Unknown action');
    },
    async resendEmail({ id }, ctx) { staffOnly(ctx); const s = await snagFor(ctx, id); return { snag: await sendSnag(s, s.reopen_reason ? 'reopen' : 'new') }; },
    async deleteSnag({ id }, ctx) { staffOnly(ctx); const s = await snagFor(ctx, id); await store.remove('snags', s.id); return {}; },

    // ---------- works tracker ----------
    async trackerPreview({ project_id, data }, ctx) {
      managerOnly(ctx); const pid = str(project_id, 60); if (!ownsProject(ctx, pid)) fail(403, 'You can only set up trackers on projects you run');
      const buf = Buffer.from(String(data || ''), 'base64'); if (!buf.length || buf.length > 5 * 1024 * 1024) fail(400, 'That file is empty or too big (5 MB max)');
      const prev = await trackerFor(pid);
      const { config, problems } = await readTracker(buf, prev && prev.config);
      if (!config) return { problems };
      const groups = [...new Set(config.fields.map(f => f.group))];
      return { problems: [], summary: { columns: config.fields.length, groups, lists: config.fields.filter(f => f.options).length, statuses: config.statuses, sites: config.sites,
        fields: config.fields.map(f => ({ name: f.name, type: TYPE_LABELS[f.type], group: f.group, options: f.options ? f.options.length : null })) },
        changes: prev ? describeChanges(prev.config, config) : null };
    },
    async trackerApply({ project_id, data, folder }, ctx) {
      managerOnly(ctx); const pid = str(project_id, 60); if (!ownsProject(ctx, pid)) fail(403, 'You can only set up trackers on projects you run');
      const buf = Buffer.from(String(data || ''), 'base64'); if (!buf.length || buf.length > 5 * 1024 * 1024) fail(400, 'That file is empty or too big (5 MB max)');
      const prev = await trackerFor(pid);
      const { config, problems } = await readTracker(buf, prev && prev.config);
      if (!config) fail(400, problems[0]);
      const file = `trackers/${pid}/${crypto.randomUUID()}.xlsx`;
      await store.putPhoto(file, buf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      await putSetting(trackerKey(pid), { value: { config, file, folder: prev ? prev.folder || '' : '' }, updated_at: Date.now(), updated_by: ctx.name });
      return { ok: true };
    },
    async trackerFolder({ project_id, folder }, ctx) {
      managerOnly(ctx); const pid = str(project_id, 60); if (!ownsProject(ctx, pid)) fail(403, 'You can only change projects you run');
      const tr = await trackerFor(pid); if (!tr) fail(400, 'Set up the tracker first');
      folder = str(folder, 1000);
      if (folder && !/^https:\/\/[a-z0-9-]+\.sharepoint\.com\//i.test(folder)) fail(400, 'That doesn\'t look like a SharePoint link. In SharePoint, use ⋯ > Copy link on the folder.');
      const row = await setting(trackerKey(pid));
      await store.update('settings', row.id, { value: { ...row.value, folder } });
      return { ok: true };
    },
    async trackerRemove({ project_id }, ctx) {
      managerOnly(ctx); const pid = str(project_id, 60); if (!ownsProject(ctx, pid)) fail(403, 'You can only change projects you run');
      await dropSetting(trackerKey(pid)); return { ok: true };
    },
    async updateTracker({ property_id, values, status, site }, ctx) {
      staffOnly(ctx); const p = await propertyFor(ctx, property_id);
      const tr = await trackerFor(p.project_id); if (!tr) fail(400, 'This project hasn\'t got a works tracker set up');
      const byKey = new Map(tr.config.fields.map(f => [f.key, f]));
      const next = { ...(p.tracker || {}) };
      for (const [k, v] of Object.entries(values || {}).slice(0, 60)) { const f = byKey.get(k); if (f) next[k] = checkValue(f, v); }
      if (site !== undefined) next._site = str(site, 100);
      const up = { tracker: next, tracker_updated_at: Date.now(), tracker_updated_by: ctx.name };
      if (status !== undefined) {
        if (status !== '' && !tr.config.statuses.some(x => x.name === status)) fail(400, 'Pick a status from this project\'s list');
        up.status = status;
      }
      try { return { property: await store.update('properties', p.id, up) }; }
      catch (e) { if (/column|schema cache/i.test(e.message || '')) fail(400, 'The database needs updating for the works tracker. Ask your admin to run supabase/schema.sql.'); throw e; }
    },

    // ---------- asbestos ----------
    async saveAsbestos(b, ctx) {
      staffOnly(ctx); const p = await propertyFor(ctx, b.id);
      if (!ASB_STATUS.includes(b.status)) fail(400, 'Pick what the asbestos survey says');
      const present = b.status === 'Asbestos present';
      if (present && !str(b.notes)) fail(400, 'Say where the asbestos is and what it is');
      const property = await store.update('properties', p.id, {
        asb_status: b.status, asb_type: str(b.type, 60), asb_ref: str(b.ref, 120),
        asb_date: /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : '', asb_notes: str(b.notes, 4000),
        asb_impact: present ? str(b.impact, 80) : '', asb_docs: strList(b.docs, 20), asb_checked_by: ctx.name, asb_checked_at: Date.now(),
      });
      return { property };
    },

    // ---------- survey questions ----------
    async currentQuestions({ fallback, project_id }, ctx) {
      staffOnly(ctx);
      if (project_id && !inScope(ctx, str(project_id, 60))) fail(403, 'That project isn\'t one of yours');
      const q = (project_id && await setting(qKey(str(project_id, 60)))) || await setting('questions');
      return q ? q.value : checkQuestions(fallback);
    },
    async saveQuestions({ questions, project_id }, ctx) {
      const pid = await questionScope(ctx, project_id);
      const value = checkQuestions(questions);
      const current = await setting(qKey(pid));
      if (current) await putSetting(prevKey(pid), { value: current.value, updated_at: current.updated_at, updated_by: current.updated_by });
      else if (pid) await putSetting(prevKey(pid), { value: { none: true }, updated_at: Date.now(), updated_by: ctx.name });
      else await dropSetting(prevKey(pid));
      await putSetting(qKey(pid), { value, updated_at: Date.now(), updated_by: ctx.name });
      return { ok: true };
    },
    // A project goes back to using the company questions
    async resetQuestions({ project_id }, ctx) {
      const pid = await questionScope(ctx, project_id); if (!pid) fail(400, 'Pick a project');
      const current = await setting(qKey(pid)); if (!current) fail(400, 'This project already uses the company questions');
      await putSetting(prevKey(pid), { value: current.value, updated_at: current.updated_at, updated_by: current.updated_by });
      await dropSetting(qKey(pid));
      return { ok: true };
    },
    async undoQuestions({ project_id }, ctx) {
      const pid = await questionScope(ctx, project_id);
      const prev = await setting(prevKey(pid)); const current = await setting(qKey(pid));
      if (!prev && !current) fail(400, 'There\'s nothing to undo');
      if (prev && !(prev.value && prev.value.none)) await putSetting(qKey(pid), { value: prev.value, updated_at: prev.updated_at, updated_by: prev.updated_by });
      else await dropSetting(qKey(pid));
      await dropSetting(prevKey(pid));
      return { ok: true };
    },

    // Admin: send today's chase emails now instead of waiting for 7am
    async runChaseNow(_, ctx) { adminOnly(ctx); return runChase(store, env); },

    // ---------- delays ----------
    async saveDelay(b, ctx) {
      staffOnly(ctx);
      const day = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '';
      const started = day(b.started), ended = day(b.ended);
      if (!DELAY_REASONS.includes(b.reason)) fail(400, 'Pick the reason for the delay');
      if (!started) fail(400, 'Pick the date the delay started');
      if (ended && ended < started) fail(400, 'The end date is before the start date');
      const row = { reason: b.reason, cause: DELAY_CAUSES.includes(b.cause) ? b.cause : '', started, ended, notes: str(b.notes, 2000), photos: strList(b.photos, 10) };
      if (ended) Object.assign(row, { status: 'resolved', resolved_by: ctx.name, resolved_at: Date.now() }); else Object.assign(row, { status: 'open', resolved_by: '', resolved_at: null });
      if (b.id) {
        const [d] = await store.select('delays', { id: str(b.id, 60) }); if (!d) fail(404, 'Delay not found');
        await propertyFor(ctx, d.property_id);
        return { delay: await store.update('delays', d.id, row) };
      }
      const p = await propertyFor(ctx, b.property_id);
      const cid = newId(b.create_id); const was = await already('delays', cid);
      if (was) return { delay: was };
      const [d] = await store.insert('delays', [{ ...(cid ? { id: cid } : {}), ...row, property_id: p.id, logged_by: ctx.name, logged_at: Date.now() }]);
      return { delay: d };
    },
    async deleteDelay({ id }, ctx) {
      staffOnly(ctx); const [d] = await store.select('delays', { id: str(id, 60) }); if (!d) fail(404, 'Delay not found');
      await propertyFor(ctx, d.property_id); await store.remove('delays', d.id); return {};
    },

    // ---------- scaffold strike call-offs ----------
    async createScaffold(b, ctx) {
      staffOnly(ctx); const p = await propertyFor(ctx, b.property_id);
      const cid = newId(b.create_id); const was = await already('scaffolds', cid);
      if (was) return { scaffold: was };
      const [c] = b.contractor_id ? await store.select('contractors', { id: str(b.contractor_id, 60) }) : [];
      if (!c || c.project_id !== p.project_id) fail(400, 'Pick the scaffolder for this project');
      const kind = b.kind === 'erect' ? 'erect' : 'strike';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.strike_date || '')) fail(400, kind === 'erect' ? 'Pick the date you want it put up' : 'Pick the date you want it struck');
      const requested_by_email = ccEmail(env, b.ccEmail);
      let [sc] = await insertTolerant(store, 'scaffolds', { ...(cid ? { id: cid } : {}),
        property_id: p.id, contractor_id: c.id, strike_date: b.strike_date, notes: str(b.notes, 2000),
        checks: strList(b.checks, 10).filter(x => (kind === 'erect' ? ERECT_CHECKS : SCAFF_CHECKS).includes(x)), photos: strList(b.photos, 10),
        requested_by: ctx.name, requested_at: Date.now(), email_status: b.sendEmail ? 'pending' : 'none', requested_by_email,
        ...(kind === 'erect' ? { kind } : {}),
      }, ['requested_by_email']);
      if (b.sendEmail) sc = await sendScaffold(sc, 'new');
      return { scaffold: sc };
    },
    async scaffoldAction({ id, op }, ctx) {
      staffOnly(ctx); const sc = await scaffoldFor(ctx, id);
      if (op === 'cancel') { if (sc.status === 'struck') fail(400, 'It\'s already struck'); let u = await store.update('scaffolds', sc.id, { status: 'cancelled', email_status: 'pending' }); u = await sendScaffold(u, 'cancel'); return { scaffold: u }; }
      if (op === 'resend') return { scaffold: await sendScaffold(sc, sc.status === 'cancelled' ? 'cancel' : 'new') };
      if (op === 'struck') return { scaffold: await store.update('scaffolds', sc.id, { status: 'struck', struck_at: Date.now(), struck_by: ctx.name }) };
      fail(400, 'Unknown action');
    },
    async scaffoldReply({ id, op, date, note, photos, certs }, ctx) {
      if (ctx.role !== 'contractor') fail(403, 'Not allowed');
      const sc = await scaffoldFor(ctx, id);
      if (sc.status === 'cancelled' || sc.status === 'struck') fail(400, sc.status === 'cancelled' ? 'This call-off has been cancelled' : 'This scaffold is already marked as struck');
      let u;
      if (op === 'confirm') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) fail(400, 'Pick the date you\'ll strike it');
        u = await updateTolerant(store, 'scaffolds', sc.id, { status: 'confirmed', confirmed_date: date, scaff_note: str(note, 2000), confirmed_at: Date.now(), last_chased: '', chase_count: 0 }, ['last_chased', 'chase_count']);
      } else if (op === 'struck') {
        const ph = strList(photos, 10); if (!ph.length) fail(400, 'Add a photo showing the scaffold has gone');
        const cd = sc.kind === 'erect' ? strList(certs, 5) : [];
        u = await store.update('scaffolds', sc.id, { status: 'struck', struck_at: Date.now(), struck_by: ctx.contractor.name, struck_photos: ph, scaff_note: str(note, 2000) || sc.scaff_note, ...(cd.length ? { cert_docs: cd } : {}) });
      } else fail(400, 'Unknown action');
      try { const x = await scaffoldContext(u); await emailPmScaffold(env, store, { scaffold: u, ...x, kind: op }); } catch (e) { console.error('pm scaffold email failed', e.message); }
      return { scaffold: u };
    },

    // ---------- contractor ----------
    async closeOut({ id, photos, note }, ctx) {
      if (ctx.role !== 'contractor') fail(403, 'Not allowed');
      const s = await snagFor(ctx, id);
      if (s.status !== 'open') fail(400, 'This snag is already closed out');
      const ph = strList(photos, 20); if (!ph.length) fail(400, 'Add a photo of the finished repair first');
      const u = await store.update('snags', s.id, { status: 'fixed', fixed_at: Date.now(), fixed_by: ctx.contractor.name, fix_photos: [...s.fix_photos, ...ph], fix_note: str(note, 2000), reopen_reason: '' });
      try { const sc = await snagContext(u); await emailPmClosedOut(env, store, { snag: u, ...sc }); } catch (e) { console.error('pm email failed', e.message); }
      return { snag: u };
    },
  };

  return {
    async rpc(body, headers, ip) {
      const action = body && body.action;
      if (!actions[action]) fail(400, 'Unknown action');
      const ctx = action === 'login' ? null : await context(headers);
      return actions[action](body.payload || {}, ctx, ip);
    },
    // The project's tracker spreadsheet, filled in with every address
    async trackerFile(project_id, headers) {
      const ctx = await context(headers); staffOnly(ctx);
      const pid = str(project_id, 60); if (!inScope(ctx, pid)) fail(403, 'That project isn\'t one of yours');
      const tr = await trackerFor(pid); if (!tr || !tr.file) fail(404, 'This project hasn\'t got a works tracker set up');
      const [project] = await store.select('projects', { id: pid });
      const props = (await store.select('properties', { project_id: pid }))
        .sort((a, b) => String((a.tracker || {})._site || '').localeCompare(String((b.tracker || {})._site || '')) || String(a.address).localeCompare(String(b.address), undefined, { numeric: true }));
      const tpl = await store.getPhoto(tr.file);
      const buffer = await fillTracker(tpl.buffer, tr.config, { projectName: project ? project.name : '', rows: props.slice(0, MAX_ROWS).map(p => ({ site: (p.tracker || {})._site || '', uprn: p.ref || '', address: [p.address, p.postcode].filter(Boolean).join(', '), status: p.status && p.status !== 'To survey' ? p.status : '', values: p.tracker || {} })) });
      return { buffer, filename: `${project ? project.name : 'Project'} - Works Tracker.xlsx`, rows: props.length };
    },
    // Photos are served only to someone who can see them: a PIN session or a contractor link
    async photo(path, auth) {
      path = str(path, 200);
      if (!/^\d{4}-\d{2}\/[0-9a-f-]{36}\.(jpg|png|webp|pdf)$/.test(path)) fail(404, 'Not found');
      if (readSession(auth, env.SESSION_SECRET)) { await context({ authorization: 'Bearer ' + auth }); return path; }
      const [c] = auth ? await store.select('contractors', { token: str(auth, 100) }) : [];
      if (!c) fail(401, 'Not allowed');
      const snags = await store.select('snags', { contractor_id: c.id });
      const scaffolds = await scaffoldsWhere({ contractor_id: c.id });
      if (snags.some(s => s.photos.includes(path) || s.fix_photos.includes(path))) return path;
      if (scaffolds.some(s => s.photos.includes(path) || s.struck_photos.includes(path) || (s.cert_docs || []).includes(path))) return path;
      const pids = [...new Set([...snags, ...scaffolds].map(s => s.property_id))];
      const props = pids.length ? await store.select('properties', { id: pids }) : [];
      if (props.some(p => (p.asb_docs || []).includes(path))) return path;
      fail(404, 'Not found');
    },
  };
}
