// Who can open Tower, with what role, and who gets the daily digest.
'use strict';
import { html, raw, qs, qsa, stamp, fmtNum, rel, href, table, badge, upgradeCard, debounce, empty, cap } from '../util.js';
import * as api from '../api.js';
import { state } from '../app.js';

const ROLES = [['owner', 'Owner', 'Everything, including accounts and admin access'], ['editor', 'Editor', 'All edits except accounts and admin access'], ['viewer', 'Viewer', 'Read-only']];
// data: 'newrole' for the grant form, or a user id for an admin's row (escaped either way).
const roleSelect = (value, data) => html`<select ${data === 'newrole' ? html`data-newrole` : html`data-role="${data}"`}>${ROLES.map(([v, l]) => html`<option value="${v}" ${raw(v === value ? 'selected' : '')}>${l}</option>`)}</select>`;

export default async function admins(ctx) {
  const owner = state.role === 'owner';
  ctx.el.innerHTML = html`<section class="card"><div class="card-head"><h2>Admins</h2><span class="muted small">Roles are enforced by the database</span></div><div data-list><p class="loading">Loading…</p></div>
      <dl class="kv">${ROLES.map(([, l, d]) => html`<dt>${l}</dt><dd class="muted small">${d}</dd>`)}</dl></section>
    <div class="grid two">
      ${owner ? html`<section class="card"><h2>Add an admin</h2><p class="muted small">The person must have signed in to Kova Maps or Tower once. Search by email, choose a role, grant.</p>
        <div class="form-grid"><label>Find account<input data-find type="search" placeholder="Start typing an email…" autocomplete="off"></label><label>Role${roleSelect('viewer', 'newrole')}</label></div><div data-matches></div></section>` : ''}
      <section class="card"><div class="card-head"><h2>Daily digest</h2><label class="inline"><input type="checkbox" data-digest> Email me</label></div>
        <p class="muted small">A morning email with sign-ups, reports, new feedback and admin actions from the last 24 hours. Preview of what it would say right now:</p>
        <div data-preview><p class="loading">Loading…</p></div>
        <h3>Recent sends</h3><div data-runs><p class="loading">Loading…</p></div>
        <p class="footnote">Sent daily at 13:00 UTC through Resend, only on days something happened. Until kovamaps.com is verified in Resend, mail only reaches the address that owns the Resend account.</p></section>
    </div>`.s;
  const list = qs('[data-list]', ctx.el);
  async function load() {
    let rows, factors;
    try { [rows, factors] = await Promise.all([api.admins(), api.mfaFactors().catch(() => [])]); }
    catch (e) { if (!ctx.alive()) return; if (e.needsUpgrade) { list.innerHTML = upgradeCard(); return; } throw e; }
    if (!ctx.alive()) return;
    // Authenticators: with two-factor required, one an owner has not approved keeps that admin out of Tower.
    const byUser = (factors || []).reduce((m, f) => ((m[f.user_id] ||= []).push(f), m), {});
    const emailOf = id => rows.find(r => r.user_id === id)?.email || 'a former admin';
    const mfaCell = a => {
      const fs = byUser[a.user_id] || [];
      if (!fs.length) return html`<span class="muted small">None</span>`;
      const mine = a.user_id === ctx.user.id;
      const approver = f => f.approved_by ? html` <span class="muted">by ${emailOf(f.approved_by)}</span>` : '';
      return html`${fs.map(f => html`<div class="small">${f.friendly_name || 'Authenticator'} <span class="muted">added ${stamp(f.created_at)}</span> ${f.approved ? html`${badge('Approved', 'ok')}${approver(f)}${f.confirmed === false ? html` ${badge('Unconfirmed', 'tone-seen')}` : ''}` : badge('Waiting for approval', 'danger')}${owner && (!f.approved || (f.confirmed === false && state.mfa?.required)) ? html` <button type="button" class="sm" data-approve="${f.factor_id}" data-email="${a.email || a.user_id}" data-mine="${mine ? '1' : ''}">${f.approved ? 'Approve again' : 'Approve'}</button>` : ''}${owner && !mine ? html` <button type="button" class="sm ghost" data-reject="${f.factor_id}" data-email="${a.email || a.user_id}">Remove</button>` : ''}</div>`)}`;
    };
    const me = rows.find(a => a.user_id === ctx.user.id);
    const dg = qs('[data-digest]', ctx.el); if (me && 'digest' in me) dg.checked = !!me.digest; else dg.disabled = true;
    dg.onchange = async () => { try { await api.setDigest(dg.checked); ctx.notice(dg.checked ? 'You will get the daily digest.' : 'Digest turned off.'); } catch (e) { dg.checked = !dg.checked; ctx.fail(e); } };
    list.innerHTML = table(['Admin', 'Role', 'Two-factor', 'Last sign-in', ''], rows.map(a => [
      html`<a class="row-link" href="${href('/users/' + a.user_id)}">${a.email || a.user_id}</a>${a.user_id === ctx.user.id ? html` ${badge('You')}` : ''}<br><span class="muted small">added ${stamp(a.added_at)}</span>`,
      a.role ? (owner && a.user_id !== ctx.user.id ? roleSelect(a.role, a.user_id) : badge(cap(a.role), a.role === 'owner' ? 'accent' : '')) : '—',
      mfaCell(a),
      a.last_sign_in_at ? rel(a.last_sign_in_at) : 'Never',
      owner && a.user_id !== ctx.user.id ? html`<button type="button" class="sm danger" data-revoke="${a.user_id}" data-email="${a.email || a.user_id}">Revoke</button>` : '',
    ]), { emptyText: 'No admins listed.' }).s;
    qsa('[data-role]', list).forEach(s => s.onchange = async () => { try { await api.setRole(s.dataset.role, s.value); ctx.notice('Role updated.'); } catch (e) { ctx.fail(e); await load(); } });
    qsa('[data-approve]', list).forEach(b => b.onclick = async () => { if (!confirm(b.dataset.mine ? 'Approve your own authenticator? This session must have used a code from it.' : `Approve this authenticator for ${b.dataset.email}? Only if they confirmed to you, outside Tower, that they added it.`)) return; b.disabled = true; try { await api.approveMfaFactor(b.dataset.approve); ctx.notice('Authenticator approved.'); await load(); } catch (err) { ctx.fail(err); b.disabled = false; } });
    qsa('[data-reject]', list).forEach(b => b.onclick = async () => { if (!confirm(`Remove this authenticator from ${b.dataset.email} and sign them out everywhere? They can then set up a new one, which an owner approves.`)) return; b.disabled = true; try { await api.rejectMfaFactor(b.dataset.reject); ctx.notice('Authenticator removed; the admin was signed out.'); await load(); } catch (err) { ctx.fail(err); b.disabled = false; } });
    qsa('[data-revoke]', list).forEach(b => b.onclick = async () => { if (!confirm(`Remove admin access from ${b.dataset.email}?`)) return; b.disabled = true; try { await api.revokeAdmin(b.dataset.revoke); ctx.notice('Admin access revoked.'); await ctx.refreshStats(); await load(); } catch (err) { ctx.fail(err); b.disabled = false; } });
  }
  const find = qs('[data-find]', ctx.el), matches = qs('[data-matches]', ctx.el);
  if (find) find.oninput = debounce(async () => {
    const q = find.value.trim(); if (q.length < 2) { matches.innerHTML = ''; return; }
    try {
      const res = await api.search(q); if (!ctx.alive() || find.value.trim() !== q) return;
      const users = res.users || [];
      matches.innerHTML = users.length ? table(['Account', 'Last sign-in', ''], users.map(u => [html`${u.display_name ? html`<strong>${u.display_name}</strong><br>` : ''}${u.email || u.user_id}`, u.last_sign_in_at ? rel(u.last_sign_in_at) : 'Never', html`<button type="button" class="sm primary" data-grant="${u.user_id}" data-email="${u.email || u.user_id}">Grant</button>`]), { stack: true }).s : empty('No accounts match.').s;
      qsa('[data-grant]', matches).forEach(b => b.onclick = async () => { const role = qs('[data-newrole]', ctx.el).value; if (!confirm(`Give ${b.dataset.email} ${role} access to Tower?`)) return; b.disabled = true; try { await api.grantAdmin(b.dataset.grant, role); ctx.notice('Admin access granted.'); find.value = ''; matches.innerHTML = ''; await ctx.refreshStats(); await load(); } catch (err) { ctx.fail(err); b.disabled = false; } });
    } catch (e) { if (ctx.alive()) matches.innerHTML = e.needsUpgrade ? upgradeCard() : html`<p class="muted">${e.message}</p>`.s; }
  }, 300);
  const preview = qs('[data-preview]', ctx.el);
  (async () => {
    try { const d = await api.digest(); if (!ctx.alive()) return;
      preview.innerHTML = html`<dl class="kv"><dt>New sign-ups</dt><dd><span class="mono">${fmtNum(d.signups)}</span></dd><dt>Active users</dt><dd><span class="mono">${fmtNum(d.active_users)} of ${fmtNum(d.total_users)}</span></dd><dt>Traffic reports</dt><dd><span class="mono">${fmtNum(d.reports)}</span></dd><dt>New feedback</dt><dd><span class="mono">${fmtNum(d.feedback)}</span> <span class="muted small">(${fmtNum(d.feedback_new_total)} untriaged in total)</span></dd><dt>Admin actions</dt><dd><span class="mono">${fmtNum(d.admin_actions)}</span></dd><dt>Recipients</dt><dd class="small">${(d.recipients || []).join(', ') || 'nobody opted in'}</dd></dl>`.s;
    } catch (e) { if (ctx.alive()) preview.innerHTML = e.needsUpgrade ? '<p class="muted small">Needs <code>supabase/migrations/0005_messages_roles.sql</code>.</p>' : html`<p class="muted small">${e.message}</p>`.s; }
  })();
  api.digestRuns().then(runs => { const host = qs('[data-runs]', ctx.el); if (!host || !ctx.alive()) return;
    host.innerHTML = runs.length ? html`<dl class="kv">${runs.map(r => html`<dt>${rel(r.at)}</dt><dd>${({ sent: () => badge('Sent', 'ok'), skipped: () => badge('Skipped'), timed_out: () => badge('Timed out', 'danger'), not_sent: () => badge('Not sent', 'danger'), sending: () => badge('Sending…'), unknown: () => badge('Unknown', 'tone-seen') }[r.outcome] || (() => badge(r.status_code ? `Failed · ${r.status_code}` : 'Failed', 'danger')))()} <span class="muted small">${r.detail || ''}</span></dd>`)}</dl>`.s : '<p class="muted small">No scheduled sends yet.</p>';
  }).catch(e => { if (!ctx.alive()) return; const host = qs('[data-runs]', ctx.el); if (host) host.innerHTML = html`<p class="muted small">${e.needsUpgrade ? 'Needs migration 0027.' : e.message}</p>`.s; });
  await load();
}
