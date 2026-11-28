import { store } from './store.js';
import { toast } from './toast.js';
import { makeCsvBlob } from './csv.js';

// ─────────────────────────────────────────────────────────────
// Supabase project config (fill these with your real values)
// ─────────────────────────────────────────────────────────────
const SUPABASE_URL = 'https://YOUR-PROJECT.supabase.co';   // TODO
const SUPABASE_ANON_KEY = 'YOUR-ANON-PUBLIC-KEY';          // TODO
store.BUCKET = 'csvs';

// Create client (called in bootstrap); false when no project is configured or the library did not load
export function initSupabase(){
  const configured = !SUPABASE_URL.includes('YOUR-PROJECT') && !SUPABASE_ANON_KEY.startsWith('YOUR-');
  if (!configured || !window.supabase?.createClient) { store.supabase = null; return false; }
  store.supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  return true;
}

// Update the UI based on auth state
export function updateAuthUI(user){
  const { signOutBtn, saveCloudBtn, toggleFilesBtn, userBadge, avatar } = store.els;
  const authed = !!user;

  // Show/hide sign-out, badge, avatar
  if (signOutBtn)  signOutBtn.style.display  = authed ? '' : 'none';
  if (userBadge)   userBadge.style.display   = authed ? '' : 'none';
  if (avatar)      avatar.style.display      = authed ? '' : 'none';
  if (authed) {
    if (userBadge) userBadge.textContent = user.email || 'Signed in';
    if (avatar)    avatar.textContent    = '😊';
  }

  // JIT auth: keep Save enabled even when not authed; it will trigger login.
  if (saveCloudBtn)   saveCloudBtn.disabled   = false;

  // Files panel is meaningful only when authed
  if (toggleFilesBtn) toggleFilesBtn.disabled = !authed;
}

// Start Google OAuth (popup or redirect) if not logged in
async function ensureAuth() {
  const { data: { user } } = await store.supabase.auth.getUser();
  if (user) return user;

  const { error } = await store.supabase.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin }
  });

  if (error) {
    toast(error.message, 'error');
    throw error;
  }

  // OAuth flow likely navigates away; when it returns, bootstrap runs again.
  // Throw a sentinel so callers can stop further work for now.
  throw new Error('AUTH_IN_PROGRESS');
}

// Sign out
export async function signOut(){
  await store.supabase.auth.signOut();
  toast('Signed out');
  if (store.els.filesPanel) store.els.filesPanel.style.display = 'none';
}

// Save current CSV to the user's folder in the private bucket
export async function saveCsvToCloud(){
  const blob = makeCsvBlob(store.recordedData); if (!blob) return;

  // Make sure the user is logged in (will prompt if needed)
  let user;
  try {
    user = await ensureAuth();
  } catch (e) {
    if (e.message === 'AUTH_IN_PROGRESS') {
      toast('Sign in to save your CSV…');
      return;
    }
    return; // real error already toasted
  }

  const ts   = new Date().toISOString().replace(/[:.]/g,'').slice(0,15);
  const name = `${ts}_${store.isCamera ? 'cam' : 'file'}.csv`;
  const path = `${user.id}/${name}`;

  const { error } = await store.supabase
    .storage.from(store.BUCKET)
    .upload(path, blob, { contentType: 'text/csv', upsert: false });

  if (error) { toast(error.message, 'error'); return; }

  toast('Saved to cloud ✅');
  await loadMyFiles();
  if (store.els.filesPanel) store.els.filesPanel.style.display = 'block';
}

// List the current user's files
export async function loadMyFiles(){
  const { data:{ user } } = await store.supabase.auth.getUser();
  const table = store.els.filesTable;
  if(!user || !table){ if (table) table.replaceChildren(); return; }

  const { data, error } = await store.supabase
    .storage.from(store.BUCKET)
    .list(user.id, { limit: 100, sortBy: { column:'created_at', order:'desc' } });

  if(error){ toast(error.message,'error'); return; }

  // built with text nodes: file names are user data and must never be parsed as HTML
  table.replaceChildren(...(data||[]).map(f=>{
    const sizeKB = Math.round((f.metadata?.size || 0)/1024);
    const created = new Date(f.created_at || Date.now()).toLocaleString();
    const id = `${user.id}/${f.name}`;
    const tr = document.createElement('tr');
    for (const text of [f.name, `${sizeKB} KB`, created]) {
      const td = document.createElement('td'); td.textContent = text; tr.appendChild(td);
    }
    const actions = document.createElement('td'); actions.className = 'actions';
    const dl = document.createElement('button'); dl.textContent = 'Download'; dl.dataset.dl = id;
    const del = document.createElement('button'); del.textContent = 'Delete'; del.dataset.del = id;
    del.style.background = 'rgba(255,100,100,.25)';
    actions.append(dl, del); tr.appendChild(actions);
    return tr;
  }));
}

// Handle click on Download/Delete in the files table
export async function handleFilesAction(e){
  const dl = e.target.getAttribute('data-dl');
  const del = e.target.getAttribute('data-del');

  if (dl){
    const { data, error } = await store.supabase
      .storage.from(store.BUCKET)
      .createSignedUrl(dl, 60*5);
    if(error){ toast(error.message,'error'); return; }
    window.open(data.signedUrl, '_blank');
  }
  else if (del){
    if(!confirm('Delete this file?')) return;
    const { error } = await store.supabase
      .storage.from(store.BUCKET)
      .remove([del]);
    if(error){ toast(error.message,'error'); return; }
    toast('Deleted'); await loadMyFiles();
  }
}
